import express from "express";
import dotenv from "dotenv";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { MercadoPagoConfig, Payment } from "mercadopago";
import { db } from "./database.js";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const mpAccessToken = String(process.env.MP_ACCESS_TOKEN || "").trim();
const mpPublicKey = String(process.env.MP_PUBLIC_KEY || "").trim();
const webhookSecret = String(process.env.MP_WEBHOOK_SECRET || "").trim();

const mpClient = mpAccessToken
  ? new MercadoPagoConfig({ accessToken: mpAccessToken })
  : null;

const mpPayment = mpClient ? new Payment(mpClient) : null;

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "../public")));

/*
  MIGRAÇÕES AUTOMÁTICAS
  Preservam os dados existentes no shopping.db.
*/

function adicionarColunaSeNaoExiste(tabela, coluna, definicao) {
  const colunas = db.prepare(`PRAGMA table_info(${tabela})`).all();
  const existe = colunas.some((item) => item.name === coluna);

  if (!existe) {
    db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${definicao}`);
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS mensagens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER,
    convidado_id INTEGER,
    autor TEXT NOT NULL,
    texto TEXT NOT NULL,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

adicionarColunaSeNaoExiste("pedidos", "pago_em", "DATETIME");
adicionarColunaSeNaoExiste("pedidos", "atualizado_em", "DATETIME");
adicionarColunaSeNaoExiste("pedidos", "mp_idempotency_key", "TEXT");

function getNotificationUrl() {
  const raw = String(process.env.WEBHOOK_URL || "").trim();
  if (!raw) return undefined;

  try {
    const url = new URL(raw);

    if (url.protocol !== "https:") return undefined;
    if (["localhost", "127.0.0.1"].includes(url.hostname)) return undefined;

    if (url.pathname.endsWith("/api/webhook/mercadopago")) {
      return url.toString();
    }

    return `${url.origin}/api/webhook/mercadopago`;
  } catch {
    return undefined;
  }
}

function extrairErroMp(err) {
  const cause = err?.cause;

  if (Array.isArray(cause) && cause.length) {
    return cause
      .map((item) => item?.description || item?.message || item?.code)
      .filter(Boolean)
      .join(" | ");
  }

  return err?.message || "Erro ao processar pagamento.";
}

function centavos(valor) {
  return Math.round(Number(valor) * 100);
}

function validarEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""));
}

function garantirConvidado(convidadoIdRaw, nomeRaw, apelidoRaw) {
  const idNum = Number(convidadoIdRaw);
  const nomeLimpo = String(nomeRaw || apelidoRaw || "Convidado").trim().slice(0, 80) || "Convidado";
  const apelidoLimpo = String(apelidoRaw || nomeLimpo).trim().slice(0, 60) || nomeLimpo;

  if (Number.isInteger(idNum) && idNum > 0) {
    const existente = db
      .prepare("SELECT id, nome, apelido FROM convidados WHERE id = ?")
      .get(idNum);

    if (existente) {
      return existente.id;
    }
  }

  const token = `auto-${crypto.randomUUID()}`;
  const inserido = db.prepare(`
    INSERT INTO convidados (nome, apelido, token)
    VALUES (?, ?, ?)
  `).run(nomeLimpo, apelidoLimpo, token);

  return Number(inserido.lastInsertRowid);
}

/*
  CONFIRMAÇÃO SEGURA DO PAGAMENTO

  Nunca confia apenas no navegador ou no webhook.
  Consulta o pagamento diretamente no Mercado Pago
  e compara pedido, valor, moeda e status.
*/

function confirmarPedidoPago(pedidoId, pagamento) {
  const pedido = db
    .prepare("SELECT * FROM pedidos WHERE id = ?")
    .get(pedidoId);

  if (!pedido || !pagamento) return false;

  const referenciaCorreta =
    String(pagamento.external_reference || "") === String(pedido.id);

  const valorCorreto =
    centavos(pagamento.transaction_amount) === centavos(pedido.total);

  const moedaCorreta = pagamento.currency_id === "BRL";
  const statusCorreto = pagamento.status === "approved";
  const idPagamento = String(pagamento.id || "");

  if (
    !referenciaCorreta ||
    !valorCorreto ||
    !moedaCorreta ||
    !statusCorreto ||
    !idPagamento
  ) {
    console.warn("Pagamento não confirmado: dados não correspondem ao pedido.");
    return false;
  }

  db.exec("BEGIN IMMEDIATE");

  try {
    const pedidoAtual = db
      .prepare("SELECT * FROM pedidos WHERE id = ?")
      .get(pedidoId);

    if (!pedidoAtual) {
      db.exec("ROLLBACK");
      return false;
    }

    if (pedidoAtual.status === "pago") {
      db.exec("COMMIT");
      return String(pedidoAtual.mp_payment_id || "") === idPagamento;
    }

    const pagamentoUsado = db
      .prepare("SELECT id FROM pedidos WHERE mp_payment_id = ? AND id <> ?")
      .get(idPagamento, pedidoId);

    if (pagamentoUsado) {
      db.exec("ROLLBACK");
      console.error("Este pagamento já está associado a outro pedido.");
      return false;
    }

    db.prepare(`
      UPDATE pedidos
      SET status = 'pago',
          mp_payment_id = ?,
          pago_em = CURRENT_TIMESTAMP,
          atualizado_em = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(idPagamento, pedidoId);

    const itens = db.prepare(`
      SELECT produto_id, quantidade, valor_unitario
      FROM itens_pedido
      WHERE pedido_id = ?
    `).all(pedidoId);

    const somarColetivo = db.prepare(`
      UPDATE produtos
      SET arrecadado = MIN(preco, arrecadado + ?)
      WHERE id = ? AND coletivo = 1
    `);

    for (const item of itens) {
      somarColetivo.run(
        Number(item.valor_unitario) * Number(item.quantidade),
        item.produto_id
      );
    }

    db.exec("COMMIT");
    return true;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/*
  CONSULTA O PAGAMENTO NO MERCADO PAGO
  e somente depois tenta confirmar o pedido.
*/

async function consultarEConfirmarPagamento(pedido) {
  if (!mpPayment || !pedido.mp_payment_id) {
    return pedido.status;
  }

  const pagamento = await mpPayment.get({
    id: String(pedido.mp_payment_id)
  });

  if (pagamento.status === "approved") {
    const confirmado = confirmarPedidoPago(pedido.id, pagamento);
    return confirmado ? "pago" : "pendente";
  }

  return pagamento.status || pedido.status;
}

/*
  STATUS DO PROJETO
*/

app.get("/api/status", (req, res) => {
  const ambiente = mpAccessToken.startsWith("APP_USR-")
    ? "production"
    : mpAccessToken.startsWith("TEST-")
      ? "test"
      : "unknown";

  res.json({
    projeto: "Aimée Cecília — A Chegada!",
    status: "Online",
    mpConfigurado: Boolean(mpPayment),
    ambiente,
    publicKey: mpPublicKey || null
  });
});

/*
  CADASTRO DE CONVIDADOS (ABERTO PARA QUALQUER VISITANTE)
*/

app.post("/api/convidados", (req, res) => {
  try {
    const nome = String(req.body?.nome || "Convidado").trim().slice(0, 80) || "Convidado";
    const apelido = String(req.body?.apelido || nome).trim().slice(0, 60) || nome;
    const token = crypto.randomUUID();

    const resultado = db.prepare(`
      INSERT INTO convidados (nome, apelido, token)
      VALUES (?, ?, ?)
    `).run(nome, apelido, token);

    res.status(201).json({
      id: Number(resultado.lastInsertRowid),
      nome,
      apelido,
      token
    });
  } catch (err) {
    console.error("Erro ao cadastrar convidado:", err);
    res.status(500).json({ erro: "Não foi possível cadastrar o convidado." });
  }
});

/*
  CATÁLOGO
*/

app.get("/api/produtos", (req, res) => {
  try {
    const produtos = db.prepare(`
      SELECT *
      FROM produtos
      WHERE ativo = 1
      ORDER BY coletivo ASC, id ASC
    `).all();

    res.json(produtos);
  } catch (err) {
    console.error("Erro ao carregar produtos:", err);
    res.status(500).json({ erro: "Erro ao carregar produtos." });
  }
});

/*
  RANKING
*/

app.get("/api/ranking", (req, res) => {
  try {
    const ranking = db.prepare(`
      SELECT
        COALESCE(NULLIF(c.apelido, ''), c.nome) AS participante,
        ROUND(SUM(p.total), 2) AS total_gasto
      FROM pedidos p
      INNER JOIN convidados c ON c.id = p.convidado_id
      WHERE p.status = 'pago'
      GROUP BY c.id
      ORDER BY total_gasto DESC
      LIMIT 20
    `).all();

    res.json(ranking);
  } catch (err) {
    console.error("Erro no ranking:", err);
    res.status(500).json({ erro: "Erro ao carregar ranking." });
  }
});

/*
  CRIAÇÃO DE PEDIDOS
  O servidor calcula os valores.
  Nunca utiliza o total enviado pelo navegador.
*/

app.post("/api/pedidos", (req, res) => {
  try {
    const itens = req.body?.itens;

    if (!Array.isArray(itens) || itens.length === 0 || itens.length > 50) {
      return res.status(400).json({
        erro: "Itens válidos são obrigatórios."
      });
    }

    const convidadoId = garantirConvidado(
      req.body?.convidadoId,
      req.body?.nome || req.body?.convidadoNome,
      req.body?.apelido
    );

    let total = 0;
    const itensValidados = [];

    for (const item of itens) {
      const produtoId = Number(item?.id);

      if (!Number.isInteger(produtoId) || produtoId <= 0) {
        return res.status(400).json({ erro: "Produto inválido." });
      }

      const produto = db.prepare(`
        SELECT *
        FROM produtos
        WHERE id = ? AND ativo = 1
      `).get(produtoId);

      if (!produto) {
        return res.status(400).json({
          erro: "Um dos produtos não está disponível."
        });
      }

      const qtd = Number(item?.qtd || 1);

      if (!Number.isInteger(qtd) || qtd < 1 || qtd > 50) {
        return res.status(400).json({ erro: "Quantidade inválida." });
      }

      let valorUnitario;

      if (Number(produto.coletivo) === 1) {
        const valor = Number(item?.valor);

        if (!Number.isFinite(valor) || valor < 10 || valor > 100000) {
          return res.status(400).json({
            erro: "A contribuição coletiva deve ser de pelo menos R$ 10,00."
          });
        }

        valorUnitario = Number(valor.toFixed(2));
      } else {
        valorUnitario = Number(produto.preco);
      }

      total += valorUnitario * qtd;

      itensValidados.push({
        produto_id: produto.id,
        quantidade: qtd,
        valor_unitario: valorUnitario
      });
    }

    total = Number(total.toFixed(2));

    if (!Number.isFinite(total) || total <= 0 || total > 100000) {
      return res.status(400).json({ erro: "Valor total inválido." });
    }

    db.exec("BEGIN IMMEDIATE");

    try {
      const pedidoInfo = db.prepare(`
        INSERT INTO pedidos (convidado_id, total, status)
        VALUES (?, ?, 'pendente')
      `).run(convidadoId, total);

      const pedidoId = Number(pedidoInfo.lastInsertRowid);

      const inserirItem = db.prepare(`
        INSERT INTO itens_pedido
        (pedido_id, produto_id, quantidade, valor_unitario)
        VALUES (?, ?, ?, ?)
      `);

      for (const item of itensValidados) {
        inserirItem.run(
          pedidoId,
          item.produto_id,
          item.quantidade,
          item.valor_unitario
        );
      }

      db.exec("COMMIT");

      res.status(201).json({
        pedidoId,
        convidadoId,
        total,
        status: "pendente"
      });
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    console.error("Erro ao criar pedido:", err);
    res.status(500).json({ erro: "Não foi possível criar o pedido." });
  }
});

/*
  CHECKOUT TRANSPARENTE
*/

app.post("/api/pagamentos/brick", async (req, res) => {
  try {
    if (!mpPayment) {
      return res.status(503).json({
        erro: "Mercado Pago não está configurado."
      });
    }

    const pedidoId = Number(req.body?.pedidoId);
    const formData = req.body?.formData;

    if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
      return res.status(400).json({ erro: "Pedido inválido." });
    }

    if (!formData || typeof formData !== "object") {
      return res.status(400).json({ erro: "Dados de pagamento inválidos." });
    }

    const pedido = db
      .prepare("SELECT * FROM pedidos WHERE id = ?")
      .get(pedidoId);

    if (!pedido) {
      return res.status(404).json({ erro: "Pedido não encontrado." });
    }

    if (pedido.status === "pago") {
      return res.json({
        status: "approved",
        statusDetail: "already_paid",
        paymentId: pedido.mp_payment_id
      });
    }

    /*
      Um pedido só pode ter uma tentativa de criação de pagamento.
      Para uma nova tentativa após recusa, crie um novo pedido.
    */

    if (pedido.mp_payment_id) {
      const pagamentoExistente = await mpPayment.get({
        id: String(pedido.mp_payment_id)
      });

      if (pagamentoExistente.status === "approved") {
        confirmarPedidoPago(pedido.id, pagamentoExistente);
      }

      return res.status(409).json({
        erro: "Este pedido já possui uma tentativa de pagamento. Atualize a página e crie um novo pedido se necessário.",
        status: pagamentoExistente.status
      });
    }

    const payer = formData.payer || {};
    const email = String(payer.email || "").trim();

    if (!validarEmail(email)) {
      return res.status(400).json({
        erro: "Informe um e-mail válido no formulário de pagamento."
      });
    }

    const metodo = String(formData.payment_method_id || "").trim();

    if (!metodo) {
      return res.status(400).json({
        erro: "Método de pagamento não informado."
      });
    }

    const idempotencyKey =
      pedido.mp_idempotency_key || `aimee-pedido-${pedido.id}`;

    db.prepare(`
      UPDATE pedidos
      SET mp_idempotency_key = ?, atualizado_em = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(idempotencyKey, pedido.id);

    const payerSeguro = {
      email
    };

    if (payer.first_name) {
      payerSeguro.first_name = String(payer.first_name).slice(0, 80);
    }

    if (payer.last_name) {
      payerSeguro.last_name = String(payer.last_name).slice(0, 80);
    }

    if (payer.identification?.type && payer.identification?.number) {
      payerSeguro.identification = {
        type: String(payer.identification.type).slice(0, 10),
        number: String(payer.identification.number).slice(0, 30)
      };
    }

    const body = {
      transaction_amount: Number(pedido.total),
      description: `Aimée Cecília — Pedido #${pedido.id}`,
      external_reference: String(pedido.id),
      payment_method_id: metodo,
      payer: payerSeguro
    };

    if (formData.token) {
      body.token = String(formData.token);
    }

    if (formData.installments) {
      body.installments = Number(formData.installments);
    }

    if (formData.issuer_id) {
      body.issuer_id = String(formData.issuer_id);
    }

    if (formData.binary_mode !== undefined) {
      body.binary_mode = Boolean(formData.binary_mode);
    }

    const notificationUrl = getNotificationUrl();

    if (notificationUrl) {
      body.notification_url = notificationUrl;
    }

    const resultado = await mpPayment.create({
      body,
      requestOptions: {
        idempotencyKey
      }
    });

    if (!resultado?.id) {
      return res.status(502).json({
        erro: "O Mercado Pago não retornou um identificador de pagamento."
      });
    }

    db.prepare(`
      UPDATE pedidos
      SET mp_payment_id = ?, atualizado_em = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(String(resultado.id), pedido.id);

    let statusFinal = resultado.status || "pending";

    if (statusFinal === "approved") {
      const confirmado = confirmarPedidoPago(pedido.id, resultado);

      if (!confirmado) {
        statusFinal = "pending";
      }
    }

    const transacao =
      resultado.point_of_interaction?.transaction_data || {};

    res.json({
      paymentId: String(resultado.id),
      status: statusFinal,
      statusDetail: resultado.status_detail || "",
      qrCode: transacao.qr_code || "",
      qrCodeBase64: transacao.qr_code_base64 || ""
    });
  } catch (err) {
    console.error("Erro no pagamento:", extrairErroMp(err));

    res.status(500).json({
      erro: extrairErroMp(err)
    });
  }
});

/*
  CONSULTA DE STATUS DO PEDIDO
*/

app.get("/api/pedidos/:id/status", async (req, res) => {
  try {
    const pedidoId = Number(req.params.id);

    if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
      return res.status(400).json({ erro: "ID inválido." });
    }

    const pedido = db
      .prepare("SELECT * FROM pedidos WHERE id = ?")
      .get(pedidoId);

    if (!pedido) {
      return res.status(404).json({ erro: "Pedido não encontrado." });
    }

    if (pedido.status === "pago") {
      return res.json({
        status: "pago",
        paymentId: pedido.mp_payment_id
      });
    }

    if (pedido.mp_payment_id && mpPayment) {
      const status = await consultarEConfirmarPagamento(pedido);

      return res.json({
        status,
        paymentId: pedido.mp_payment_id
      });
    }

    res.json({
      status: pedido.status,
      paymentId: pedido.mp_payment_id
    });
  } catch (err) {
    console.error("Erro ao consultar pedido:", err);
    res.status(500).json({ erro: "Erro ao consultar pagamento." });
  }
});

/*
  WEBHOOK MERCADO PAGO
  Valida assinatura HMAC antes de consultar o pagamento.
*/

function validarAssinaturaWebhook(req) {
  if (!webhookSecret) return false;

  const assinatura = String(req.headers["x-signature"] || "");
  const requestId = String(req.headers["x-request-id"] || "");
  const dataId = String(
    req.query["data.id"] || req.body?.data?.id || ""
  ).toLowerCase();

  const partes = Object.fromEntries(
    assinatura.split(",").map((parte) => {
      const [chave, ...valor] = parte.trim().split("=");
      return [chave, valor.join("=")];
    })
  );

  const ts = partes.ts;
  const v1 = partes.v1;

  if (!ts || !v1 || !dataId || !requestId) return false;

  const manifesto =
    `id:${dataId};request-id:${requestId};ts:${ts};`;

  const esperado = crypto
    .createHmac("sha256", webhookSecret)
    .update(manifesto)
    .digest("hex");

  try {
    const recebidoBuffer = Buffer.from(v1, "hex");
    const esperadoBuffer = Buffer.from(esperado, "hex");

    return (
      recebidoBuffer.length === esperadoBuffer.length &&
      crypto.timingSafeEqual(recebidoBuffer, esperadoBuffer)
    );
  } catch {
    return false;
  }
}

app.post("/api/webhook/mercadopago", async (req, res) => {
  try {
    if (!validarAssinaturaWebhook(req)) {
      return res.sendStatus(401);
    }

    const tipo = req.body?.type || req.query?.type;

    if (tipo && tipo !== "payment") {
      return res.sendStatus(200);
    }

    const paymentId = String(
      req.query["data.id"] || req.body?.data?.id || ""
    );

    if (!paymentId || !mpPayment) {
      return res.sendStatus(400);
    }

    const pagamento = await mpPayment.get({
      id: paymentId
    });

    const pedidoId = Number(pagamento.external_reference);

    if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
      return res.sendStatus(200);
    }

    if (pagamento.status === "approved") {
      confirmarPedidoPago(pedidoId, pagamento);
    }

    return res.sendStatus(200);
  } catch (err) {
    console.error("Erro no webhook:", err);
    return res.sendStatus(500);
  }
});

/*
  MURAL DE CARINHO
*/

app.post("/api/mensagens", (req, res) => {
  try {
    const texto = String(req.body?.texto || "").trim().slice(0, 600);
    const autor = String(
      req.body?.autor || "Convidado"
    ).trim().slice(0, 60) || "Convidado";

    const pedidoId = Number(req.body?.pedidoId) || null;
    const convidadoIdRaw = Number(req.body?.convidadoId) || null;
    const convidadoExiste = convidadoIdRaw
      ? db.prepare("SELECT id FROM convidados WHERE id = ?").get(convidadoIdRaw)
      : null;
    const convidadoId = convidadoExiste ? convidadoExiste.id : null;

    if (!texto) {
      return res.status(400).json({
        erro: "Escreva uma mensagem antes de enviar."
      });
    }

    const info = db.prepare(`
      INSERT INTO mensagens
      (pedido_id, convidado_id, autor, texto)
      VALUES (?, ?, ?, ?)
    `).run(pedidoId, convidadoId, autor, texto);

    res.status(201).json({
      id: Number(info.lastInsertRowid),
      autor,
      texto
    });
  } catch (err) {
    console.error("Erro no mural:", err);
    res.status(500).json({ erro: "Não foi possível publicar a mensagem." });
  }
});

app.get("/api/mensagens", (req, res) => {
  try {
    const lista = db.prepare(`
      SELECT id, autor, texto, criado_em
      FROM mensagens
      ORDER BY id DESC
      LIMIT 50
    `).all();

    res.json(lista);
  } catch (err) {
    console.error("Erro ao carregar mural:", err);
    res.status(500).json({ erro: "Não foi possível carregar o mural." });
  }
});

/*
  TRATAMENTO DE ERROS E INICIALIZAÇÃO
*/

app.use((err, req, res, next) => {
  console.error("Erro inesperado:", err);
  res.status(500).json({ erro: "Erro interno do servidor." });
});


/*
  SEED: PRESENTES DIVERTIDOS (IDs reais no SQLite para checkout/Pix)
*/
try {
  const presentesDivertidosSeed = [
    { nome: "Dia de Spa para a Mamãe", preco: 150.00, categoria: "Presentes Divertidos", descricao: "Vale silêncio, escalda-pés e 1 hora de paz garantida.", imagem: "" },
    { nome: "Protetor de Sono contra Ronco do Papai", preco: 50.00, categoria: "Presentes Divertidos", descricao: "Kit emergência: tampão de ouvido + fé no coração.", imagem: "" },
    { nome: "Só uma Lembrancinha, Não Repara Não", preco: 30.00, categoria: "Presentes Divertidos", descricao: "Clássico de quem vai com amor e bom humor.", imagem: "" },
    { nome: "Auxílio-Café para Madrugada", preco: 40.00, categoria: "Presentes Divertidos", descricao: "Combustível oficial para os primeiros meses da Aimée.", imagem: "" },
    { nome: "Curso Intensivo de Trocar Fralda", preco: 60.00, categoria: "Presentes Divertidos", descricao: "Nível avançado: sem sustos e sem vazar.", imagem: "" }
  ];

  const cols = db.prepare("PRAGMA table_info(produtos)").all().map((c) => c.name);
  const existeStmt = db.prepare("SELECT id FROM produtos WHERE LOWER(nome) = LOWER(?) LIMIT 1");

  for (const p of presentesDivertidosSeed) {
    if (existeStmt.get(p.nome)) continue;
    const campos = [];
    const valores = [];

    if (cols.includes("nome")) { campos.push("nome"); valores.push(p.nome); }
    if (cols.includes("preco")) { campos.push("preco"); valores.push(p.preco); }
    if (cols.includes("valor")) { campos.push("valor"); valores.push(p.preco); }
    if (cols.includes("categoria")) { campos.push("categoria"); valores.push(p.categoria); }
    if (cols.includes("descricao")) { campos.push("descricao"); valores.push(p.descricao); }
    if (cols.includes("imagem")) { campos.push("imagem"); valores.push(p.imagem); }
    if (cols.includes("ativo")) { campos.push("ativo"); valores.push(1); }

    if (campos.length >= 2) {
      const placeholders = campos.map(() => "?").join(", ");
      db.prepare(`INSERT INTO produtos (${campos.join(", ")}) VALUES (${placeholders})`).run(...valores);
    }
  }
} catch (err) {
  console.error("Erro no seed de Presentes Divertidos:", err);
}

app.listen(PORT, () => {
  console.log("---------------------------------------");
  console.log("Aimée Cecília — A Chegada!");
  console.log(`Servidor: http://localhost:${PORT}`);
  console.log(`Mercado Pago: ${mpPayment ? "Configurado" : "Não configurado"}`);
  console.log("---------------------------------------");
});
