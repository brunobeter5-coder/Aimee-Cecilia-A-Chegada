let produtos = [];
let carrinho = [];

try {
  const salvo = JSON.parse(localStorage.getItem("aimee_carrinho") || "[]");
  carrinho = Array.isArray(salvo) ? salvo : [];
} catch {
  carrinho = [];
}

let categoriaAtiva = "Todas";
let brickController = null;
let pollingTimer = null;
let ultimoPedidoId = null;
let checkoutEmAndamento = false;

const moeda = (valor) =>
  Number(valor || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });

function escapeHtml(texto) {
  return String(texto ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeJsAttr(texto) {
  return String(texto ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'");
}

function elemento(id) {
  return document.getElementById(id);
}

function salvarCarrinho() {
  localStorage.setItem("aimee_carrinho", JSON.stringify(carrinho));
  atualizarCarrinhoUI();
}

function pararMonitoramento() {
  if (pollingTimer) {
    clearInterval(pollingTimer);
    pollingTimer = null;
  }
}

async function removerBrick() {
  if (brickController) {
    try {
      await brickController.unmount();
    } catch (err) {
      console.warn("Não foi possível desmontar o Brick:", err);
    }

    brickController = null;
  }
}

function mostrarErro(mensagem) {
  alert(mensagem || "Ocorreu um erro. Tente novamente.");
}

async function lerResposta(resp) {
  const dados = await resp.json().catch(() => ({}));

  if (!resp.ok) {
    throw new Error(dados.erro || "Não foi possível concluir a operação.");
  }

  return dados;
}

/*
  ENTRADA DO CONVIDADO
*/
function mostrarCartaBoasVindas(convidado) {
  const overlay = elemento("tela-carta");
  const envelope = elemento("carta-envelope");
  const destaque = elemento("carta-nome-destaque");
  const mensagem = elemento("carta-mensagem");
  const btnEntrar = elemento("btn-entrar-loja");
  const btnPular = elemento("btn-pular-carta");

  if (!overlay || !envelope) {
    abrirShopping(convidado);
    return;
  }

  const nomeBruto = (convidado.apelido || convidado.nome || "nosso convidado especial").trim();
  const nomeExibicao = nomeBruto.charAt(0).toUpperCase() + nomeBruto.slice(1);

  if (destaque) destaque.textContent = nomeExibicao;
  if (mensagem) {
    const seguro = typeof escapeHtml === "function" ? escapeHtml(nomeExibicao) : nomeExibicao;
    mensagem.innerHTML =
      `<strong>${seguro}</strong>, se você recebeu este convite, não foi por acaso. ` +
      `Você tem um lugar muito especial na nossa história e na nossa vida.<br><br>` +
      `A chegada da <strong>Aimée Cecília</strong> está transformando tudo em amor, e queremos que ela ` +
      `cresça cercada por pessoas que realmente importam para nós — assim como você.<br><br>` +
      `Obrigado por caminhar com a gente nesse momento tão único. Sinta-se em casa!`;
  }

  elemento("tela-entrada")?.classList.add("hidden");
  overlay.classList.remove("hidden", "is-fechando");

  let progresso = 0.08;
  let touchY = null;
  let finalizado = false;

  const aplicarProgresso = (delta) => {
    if (finalizado) return;
    progresso = Math.max(0, Math.min(1, progresso + delta));
    envelope.style.setProperty("--expand", progresso.toFixed(3));
    if (progresso >= 0.96) finalizar();
  };

  const onWheel = (e) => aplicarProgresso(e.deltaY / 520);
  const onTouchStart = (e) => { touchY = e.touches[0]?.clientY ?? null; };
  const onTouchMove = (e) => {
    if (touchY === null) return;
    const atual = e.touches[0]?.clientY ?? touchY;
    aplicarProgresso((touchY - atual) / 260);
    touchY = atual;
  };

  function finalizar() {
    if (finalizado) return;
    finalizado = true;
    overlay.removeEventListener("wheel", onWheel);
    overlay.removeEventListener("touchstart", onTouchStart);
    overlay.removeEventListener("touchmove", onTouchMove);
    overlay.classList.add("is-fechando");
    setTimeout(() => {
      overlay.classList.add("hidden");
      overlay.classList.remove("is-fechando");
      abrirShopping(convidado);
    }, 320);
  }

  aplicarProgresso(0);
  overlay.addEventListener("wheel", onWheel, { passive: true });
  overlay.addEventListener("touchstart", onTouchStart, { passive: true });
  overlay.addEventListener("touchmove", onTouchMove, { passive: true });

  if (btnEntrar) btnEntrar.onclick = finalizar;
  if (btnPular) btnPular.onclick = finalizar;
}

async function entrar() {
  const nomeInput = elemento("nome");
  const apelidoInput = elemento("apelido");
  const btn = elemento("btn-entrar");

  if (!nomeInput || !btn) return;

  const nome = nomeInput.value.trim();
  const apelido = apelidoInput?.value.trim() || "";

  if (!nome) {
    mostrarErro("Por favor, informe seu nome!");
    nomeInput.focus();
    return;
  }

  btn.disabled = true;
  btn.textContent = "ENTRANDO...";

  try {
    const resp = await fetch("/api/convidados", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nome, apelido })
    });

    const dados = await lerResposta(resp);

    localStorage.setItem("aimee_convidado", JSON.stringify(dados));

    mostrarCartaBoasVindas(dados);
  } catch (err) {
    mostrarErro(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Entrar no Chá de Bebê da Aimée";
  }
}

/*
  ABERTURA DO SHOPPING
*/

async function abrirShopping(convidado) {
  if (!convidado?.id) return;

  elemento("tela-entrada")?.classList.add("hidden");
  elemento("tela-shopping")?.classList.remove("hidden");

  const exibicao = convidado.apelido || convidado.nome || "Convidado";
  const saudacao = elemento("saudacao");

  if (saudacao) {
    saudacao.textContent = `Olá, ${exibicao}!`;
  }

  await Promise.allSettled([
    carregarProdutos(),
    carregarRanking(),
    carregarMensagens()
  ]);

  atualizarCarrinhoUI();
}

/*
  PRODUTOS E CATEGORIAS
*/

async function carregarProdutos() {
  const resp = await fetch("/api/produtos");
  const dados = await lerResposta(resp);

  produtos = Array.isArray(dados) ? dados : [];

  const categorias = [
    "Todas",
    ...new Set(produtos.map((p) => p.categoria).filter(Boolean))
  ];

  if (!categorias.includes(categoriaAtiva)) {
    categoriaAtiva = "Todas";
  }

  const nav = elemento("categorias");

  if (nav) {
    nav.innerHTML = categorias
      .map((cat) => {
        const ativa = cat === categoriaAtiva ? "ativa" : "";

        return `
          <button
            class="cat-btn ${ativa}"
            type="button"
            onclick="filtrarCategoria('${escapeJsAttr(cat)}')"
          >
            ${escapeHtml(cat)}
          </button>
        `;
      })
      .join("");
  }

  renderizarCatalogo();
}

function filtrarCategoria(cat) {
  categoriaAtiva = cat;

  document.querySelectorAll(".cat-btn").forEach((btn) => {
    btn.classList.toggle("ativa", btn.textContent.trim() === cat);
  });

  renderizarCatalogo();
}

function renderizarCatalogo() {
  const catalogo = elemento("catalogo");
  if (!catalogo) return;

  const lista =
    categoriaAtiva === "Todas"
      ? produtos
      : produtos.filter((p) => p.categoria === categoriaAtiva);

  if (!lista.length) {
    catalogo.innerHTML = `
      <p style="color:#9A7262;font-size:14px;">
        Nenhum presente encontrado nesta categoria.
      </p>
    `;
    return;
  }

  catalogo.innerHTML = lista
    .map((p) => {
      const preco = Number(p.preco || 0);
      const arrecadado = Number(p.arrecadado || 0);
      const coletivo = Number(p.coletivo) === 1;

      const pct =
        coletivo && preco > 0
          ? Math.min(100, Math.round((arrecadado / preco) * 100))
          : 0;

      const restante = Math.max(0, preco - arrecadado);

      const imagemSegura = escapeHtml(p.imagem || "");

      return `
        <article class="card">
          <img
            src="${imagemSegura}"
            alt="${escapeHtml(p.nome)}"
            loading="lazy"
            onerror="this.style.background='#FCEBF0'; this.removeAttribute('src');"
          />

          <div class="card-body">
            <span class="badge-cat">
              ${escapeHtml(p.categoria)}
              ${coletivo ? " • Coletivo" : ""}
            </span>

            <h3>${escapeHtml(p.nome)}</h3>

            <p>${escapeHtml(p.descricao || "")}</p>

            <div class="preco">${moeda(preco)}</div>

            ${
              coletivo
                ? `
                  <div class="progresso-box">
                    <div class="progresso-barra">
                      <div
                        class="progresso-fill"
                        style="width:${pct}%"
                      ></div>
                    </div>

                    <div class="progresso-texto">
                      Arrecadado: ${moeda(arrecadado)}
- Restante: ${moeda(restante)}
                    </div>
                  </div>

                  <input
                    class="input-cota"
                    type="number"
                    min="10"
                    max="100000"
                    step="5"
                    id="cota-${Number(p.id)}"
                    value="50"
                    placeholder="Valor da contribuição (R$)"
                  />
                `
                : ""
            }

            <button
              class="btn-add"
              type="button"
              onclick="adicionar(${Number(p.id)})"
            >
              ${coletivo ? "CONTRIBUIR" : "ADICIONAR AO CARRINHO"}
            </button>
          </div>
        </article>
      `;
    })
    .join("");
}

/*
  CARRINHO
*/

function adicionar(id) {
  const produto = produtos.find(
    (item) => Number(item.id) === Number(id)
  );

  if (!produto) return;

  const coletivo = Number(produto.coletivo) === 1;

  if (coletivo) {
    const input = elemento(`cota-${produto.id}`);
    const valor = Number(input?.value || 0);

    if (!Number.isFinite(valor) || valor < 10 || valor > 100000) {
      mostrarErro("A contribuição deve ser de pelo menos R$ 10,00.");
      return;
    }

    carrinho.push({
      id: Number(produto.id),
      nome: `${produto.nome} (Cota)`,
      valor: Number(valor.toFixed(2)),
      qtd: 1
    });
  } else {
    const existente = carrinho.find(
      (item) =>
        Number(item.id) === Number(produto.id) &&
        !String(item.nome).includes("(Cota)")
    );

    if (existente) {
      existente.qtd = Number(existente.qtd || 1) + 1;
    } else {
      carrinho.push({
        id: Number(produto.id),
        nome: produto.nome,
        valor: Number(produto.preco),
        qtd: 1
      });
    }
  }

  salvarCarrinho();
}

function remover(index) {
  if (index < 0 || index >= carrinho.length) return;

  carrinho.splice(index, 1);
  salvarCarrinho();
}

function atualizarCarrinhoUI() {
  const qtdTotal = carrinho.reduce(
    (acc, item) => acc + Number(item.qtd || 1),
    0
  );

  const valorTotal = carrinho.reduce(
    (acc, item) =>
      acc + Number(item.valor || 0) * Number(item.qtd || 1),
    0
  );

  const qtd = elemento("qtd-carrinho");
  const total = elemento("carrinho-total");
  const subtotal = elemento("summary-subtotal");
  const box = elemento("carrinho-itens");

  if (qtd) qtd.textContent = qtdTotal;
  if (total) total.textContent = moeda(valorTotal);
  if (subtotal) subtotal.textContent = moeda(valorTotal);

  if (!box) return;

  if (!carrinho.length) {
    box.innerHTML = `
      <p style="color:#9A7262;font-size:14px;">
        Seu carrinho está vazio.
      </p>
    `;
    return;
  }

  box.innerHTML = carrinho
    .map(
      (item, idx) => `
        <div class="item-carrinho">
          <div>
            <strong>${escapeHtml(item.nome)}</strong><br />
            <small>
              ${Number(item.qtd || 1)}x ${moeda(item.valor)}
            </small>
          </div>

          <button type="button" onclick="remover(${idx})">
            Remover
          </button>
        </div>
      `
    )
    .join("");
}

/*
  ABRIR E FECHAR CARRINHO
*/

function toggleCarrinho() {
  const drawer = elemento("carrinho-drawer");
  const backdrop = elemento("carrinho-backdrop");

  if (!drawer || !backdrop) return;

  const vaiFechar = !drawer.classList.contains("hidden");

  drawer.classList.toggle("hidden");
  backdrop.classList.toggle("hidden");

  /*
    Fechar o carrinho não cancela um pagamento Pix.
    O monitoramento continua ativo até o pagamento ser confirmado.
  */

  if (vaiFechar && !ultimoPedidoId) {
    // Nenhuma ação necessária.
  }
}

/*
  QUEM JÁ PARTICIPOU (SEM VALORES)
*/

async function carregarRanking() {
  const box = elemento("ranking-lista");
  if (!box) return;

  try {
    const resp = await fetch("/api/ranking");
    const ranking = await lerResposta(resp);

    if (!Array.isArray(ranking) || !ranking.length) {
      box.innerHTML = `
        <p style="color:#9A7262;font-size:14px;">
          Ainda não há participações confirmadas. Seja o primeiro!
        </p>
      `;
      return;
    }

    box.innerHTML = ranking
      .map(
        (r) => `
          <div class="ranking-item">
            <span>💖 ${escapeHtml(r.participante || r.nome || "Convidado")}</span>
          </div>
        `
      )
      .join("");
  } catch (err) {
    console.error("Erro ao carregar participantes:", err);
  }
}

/*
  MONITORAMENTO DO PAGAMENTO

  O pedido só limpa o carrinho depois da confirmação.
*/

function iniciarMonitoramentoPagamento(pedidoId) {
  pararMonitoramento();

  ultimoPedidoId = pedidoId;

  let consultas = 0;

  pollingTimer = setInterval(async () => {
    consultas++;

    try {
      const resp = await fetch(`/api/pedidos/${pedidoId}/status`);
      const dados = await lerResposta(resp);

      if (dados.status === "pago") {
        pararMonitoramento();
        await mostrarTelaSucesso(pedidoId);
        return;
      }

      if (
        dados.status === "rejected" ||
        dados.status === "cancelled"
      ) {
        pararMonitoramento();

        await removerBrick();

        elemento("pix-box")?.classList.add("hidden");
        elemento("brick-wrapper")?.classList.add("hidden");

        const btn = elemento("btn-finalizar");

        if (btn) {
          btn.classList.remove("hidden");
          btn.disabled = false;
          btn.textContent = "Tentar novamente";
        }

        mostrarErro(
          "O pagamento não foi aprovado. Seus presentes continuam no carrinho. Você pode tentar novamente."
        );

        ultimoPedidoId = null;
        return;
      }

      /*
        Não cancela o monitoramento por quantidade de consultas.
        Pagamentos Pix podem levar algum tempo para serem confirmados.
      */
    } catch (err) {
      console.warn("Aguardando atualização do pagamento:", err.message);
    }
  }, 5000);
}

/*
  PAGAMENTO APROVADO
*/

async function mostrarTelaSucesso(pedidoId) {
  ultimoPedidoId = pedidoId;

  pararMonitoramento();

  carrinho = [];
  salvarCarrinho();

  elemento("pix-box")?.classList.add("hidden");
  elemento("brick-wrapper")?.classList.add("hidden");
  elemento("btn-finalizar")?.classList.add("hidden");
  elemento("sucesso-box")?.classList.remove("hidden");

  const boxMsg = elemento("pos-pagamento-mensagem");
  if (boxMsg) {
    boxMsg.classList.remove("hidden");
    elemento("mensagem-aimee")?.focus();
  }

  await removerBrick();

  await Promise.allSettled([
    carregarProdutos(),
    carregarRanking()
  ]);
}

/*
  MURAL DE CARINHO
*/

async function enviarMensagemPosPagamento() {
  const txt = elemento("mensagem-aimee") || elemento("msg-carinho");
  const statusEl = elemento("status-mensagem-aimee");
  const btn = elemento("btn-enviar-mensagem");

  if (!txt) return;

  const texto = txt.value.trim();

  if (!texto) {
    if (statusEl) {
      statusEl.textContent = "Escreva uma mensagem carinhosa antes de enviar.";
    } else {
      mostrarErro("Escreva uma mensagem carinhosa primeiro!");
    }
    txt.focus();
    return;
  }

  const convidado = JSON.parse(
    localStorage.getItem("aimee_convidado") || "null"
  );

  if (btn) {
    btn.disabled = true;
    btn.textContent = "ENVIANDO...";
  }

  try {
    const resp = await fetch("/api/mensagens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pedidoId: ultimoPedidoId,
        convidadoId: convidado?.id || null,
        autor: convidado?.apelido || convidado?.nome || "Convidado",
        texto
      })
    });

    await lerResposta(resp);

    txt.value = "";

    await carregarMensagens();

    if (statusEl) {
      statusEl.textContent = "Seu carinho foi enviado para nós e para a Aimée Cecília! ♥";
    } else {
      alert("Seu carinho foi publicado no mural da Aimée! ♥");
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = err.message || "Não foi possível enviar sua mensagem.";
    } else {
      mostrarErro(err.message);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "ENVIAR MENSAGEM";
    }
  }
}

async function enviarCarinho() {
  return enviarMensagemPosPagamento();
}

async function carregarMensagens() {
  const box = elemento("mural-mensagens");
  if (!box) return;

  try {
    const resp = await fetch("/api/mensagens");
    const lista = await lerResposta(resp);

    if (!Array.isArray(lista) || !lista.length) {
      box.innerHTML = `
        <p style="color:#9A7262;font-size:14px;">
          Seja o primeiro a deixar um carinho para a Aimée Cecília!
        </p>
      `;
      return;
    }

    box.innerHTML = lista
      .map(
        (m) => `
          <div class="mural-item">
            <strong>${escapeHtml(m.autor)}</strong>
            <p>${escapeHtml(m.texto)}</p>
          </div>
        `
      )
      .join("");
  } catch {
    box.innerHTML = `
      <p style="color:#9A7262;font-size:14px;">
        Não foi possível carregar o mural agora.
      </p>
    `;
  }
}

/*
  FINALIZAR PEDIDO E ABRIR CHECKOUT
*/

async function finalizarPedido() {
  if (checkoutEmAndamento) return;

  if (!carrinho.length) {
    mostrarErro("Adicione pelo menos um presente ao carrinho.");
    return;
  }

  const convidado = JSON.parse(
    localStorage.getItem("aimee_convidado") || "null"
  );

  if (!convidado?.id) {
    mostrarErro("Informe seu nome na entrada antes de finalizar.");
    return;
  }

  const btn = elemento("btn-finalizar");

  if (!btn) {
    mostrarErro("Não encontrei o botão de finalizar pedido.");
    return;
  }

  checkoutEmAndamento = true;

  btn.disabled = true;
  btn.textContent = "CARREGANDO CHECKOUT...";

  try {
    const statusResp = await fetch("/api/status");
    const statusData = await lerResposta(statusResp);

    if (!statusData.mpConfigurado) {
      throw new Error("Mercado Pago não está configurado no servidor.");
    }

    if (!statusData.publicKey) {
      throw new Error("MP_PUBLIC_KEY não configurada no arquivo .env.");
    }

    /*
      Cria um pedido novo para cada tentativa de checkout.
      Os valores são recalculados pelo servidor.
    */

    const respPedido = await fetch("/api/pedidos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        convidadoId: convidado.id,
        itens: carrinho
      })
    });

    const pedido = await lerResposta(respPedido);

    ultimoPedidoId = pedido.pedidoId;

    elemento("pix-box")?.classList.add("hidden");
    elemento("sucesso-box")?.classList.add("hidden");
    elemento("pos-pagamento-mensagem")?.classList.add("hidden");

    await removerBrick();

    const brickWrapper = elemento("brick-wrapper");

    if (!brickWrapper || !elemento("paymentBrick_container")) {
      throw new Error(
        "Não encontrei o espaço do formulário de pagamento no HTML."
      );
    }

    brickWrapper.classList.remove("hidden");

    const mp = new MercadoPago(statusData.publicKey, {
      locale: "pt-BR"
    });

    const bricksBuilder = mp.bricks();

    brickController = await bricksBuilder.create(
      "payment",
      "paymentBrick_container",
      {
        initialization: {
          amount: Number(pedido.total),
          payer: {
            email: ""
          }
        },

        customization: {
          paymentMethods: {
            creditCard: "all",
            debitCard: "all",
            bankTransfer: "all",
            maxInstallments: 12
          }
        },

        callbacks: {
          onReady: () => {
            btn.classList.add("hidden");
          },

          onSubmit: async ({ formData }) => {
            try {
              const emailDigitado = String(
                formData?.payer?.email || ""
              ).trim();

              if (!emailDigitado) {
                throw new Error(
                  "Informe seu e-mail no formulário do Mercado Pago."
                );
              }

              /*
                Não inventa e-mail.
                O servidor também verifica o e-mail recebido.
              */

              const respPay = await fetch("/api/pagamentos/brick", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({
                  pedidoId: pedido.pedidoId,
                  formData
                })
              });

              const pay = await respPay.json().catch(() => ({}));

              if (!respPay.ok) {
                throw new Error(
                  pay.erro || "O pagamento não foi concluído."
                );
              }

              console.log("Resposta do Mercado Pago:", {
                status: pay.status,
                paymentId: pay.paymentId
              });

              /*
                PIX GERADO

                O carrinho permanece salvo até o pagamento
                ser confirmado pelo servidor.
              */

              if (pay.qrCodeBase64 || pay.qrCode) {
                const box = elemento("pix-box");
                const img = elemento("pix-img");
                const txt = elemento("pix-copia");

                if (!box || !img || !txt) {
                  throw new Error(
                    "Os campos de exibição do Pix não foram encontrados no HTML."
                  );
                }

                if (pay.qrCodeBase64) {
                  img.src = `data:image/png;base64,${pay.qrCodeBase64}`;
                  img.classList.remove("hidden");
                } else {
                  img.removeAttribute("src");
                  img.classList.add("hidden");
                }

                txt.value = pay.qrCode || "";

                /*
                  O código Pix Copia e Cola é o código correto.
                  Não existe código de barras inventado.
                */

                const svg = elemento("pix-barcode");
                const textoBarcode = elemento("pix-barcode-texto");

                if (svg) svg.innerHTML = "";
                if (textoBarcode) textoBarcode.textContent = "";

                brickWrapper.classList.add("hidden");

                await removerBrick();

                box.classList.remove("hidden");

                btn.classList.add("hidden");

                iniciarMonitoramentoPagamento(pedido.pedidoId);

                return pay;
              }

              /*
                PAGAMENTO APROVADO
              */

              if (pay.status === "approved") {
                await mostrarTelaSucesso(pedido.pedidoId);
                return pay;
              }

              /*
                PAGAMENTO PENDENTE OU EM ANÁLISE
              */

              if (
                pay.status === "pending" ||
                pay.status === "in_process"
              ) {
                brickWrapper.classList.add("hidden");

                await removerBrick();

                btn.classList.add("hidden");

                alert(
                  "Seu pagamento está sendo analisado. O site verificará automaticamente a confirmação."
                );

                iniciarMonitoramentoPagamento(pedido.pedidoId);

                return pay;
              }

              /*
                RECUSADO OU OUTRO STATUS

                Mantém os itens no carrinho.
                Uma nova tentativa cria outro pedido.
              */

              brickWrapper.classList.add("hidden");

              await removerBrick();

              btn.classList.remove("hidden");
              btn.disabled = false;
              btn.textContent = "Tentar novamente";

              ultimoPedidoId = null;

              throw new Error(
                `Pagamento não aprovado. Status: ${pay.status || "não informado"}. Seus itens continuam no carrinho.`
              );
            } catch (err) {
              console.error("Erro no envio do pagamento:", err);

              brickWrapper.classList.add("hidden");

              await removerBrick();

              btn.classList.remove("hidden");
              btn.disabled = false;
              btn.textContent = "Tentar novamente";

              throw err;
            }
          },

          onError: (error) => {
            console.error("Erro no Payment Brick:", error);

            mostrarErro(
              "O formulário de pagamento apresentou um erro. Seus itens continuam no carrinho."
            );

            btn.classList.remove("hidden");
            btn.disabled = false;
            btn.textContent = "Tentar novamente";
          }
        }
      }
    );
  } catch (err) {
    console.error("Erro ao abrir checkout:", err);

    elemento("brick-wrapper")?.classList.add("hidden");

    btn.classList.remove("hidden");
    btn.disabled = false;
    btn.textContent = "Pagar e finalizar";

    mostrarErro(err.message);
  } finally {
    checkoutEmAndamento = false;
  }
}

/*
  COPIAR PIX
*/

async function copiarPix() {
  const txt = elemento("pix-copia");

  if (!txt) return;

  const codigo = txt.value.trim();

  if (!codigo) {
    mostrarErro("O código Pix ainda não está disponível.");
    return;
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(codigo);
    } else {
      txt.focus();
      txt.select();
      document.execCommand("copy");
    }

    alert("Código Pix copiado!");
  } catch {
    txt.focus();
    txt.select();

    mostrarErro("Selecione e copie o código Pix manualmente.");
  }
}

/*
  TECLA ESC PARA FECHAR CARRINHO
*/

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    const drawer = elemento("carrinho-drawer");

    if (drawer && !drawer.classList.contains("hidden")) {
      toggleCarrinho();
    }
  }
});

/*
  RESTAURAR CONVIDADO
*/

const convidadoSalvo = localStorage.getItem("aimee_convidado");

if (convidadoSalvo) {
  try {
    const convidado = JSON.parse(convidadoSalvo);

    abrirShopping(convidado).catch((err) => {
      console.error("Erro ao restaurar convidado:", err);
    });
  } catch {
    localStorage.removeItem("aimee_convidado");
  }
}

async function enviarMensagemMural() {
  const txt = elemento("mensagem-mural");
  const statusEl = elemento("status-mensagem-mural");
  const btn = elemento("btn-enviar-mural");

  if (!txt) return;

  const texto = txt.value.trim();
  if (!texto) {
    if (statusEl) statusEl.textContent = "Escreva um recado antes de enviar.";
    txt.focus();
    return;
  }

  const convidado = JSON.parse(
    localStorage.getItem("aimee_convidado") || "null"
  );
  const autor = (convidado?.apelido || convidado?.nome || "Convidado").trim();

  if (btn) {
    btn.disabled = true;
    btn.textContent = "ENVIANDO...";
  }
  if (statusEl) statusEl.textContent = "";

  try {
    const resp = await fetch("/api/mensagens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        texto,
        autor,
        convidadoId: convidado?.id || null
      })
    });

    const dados = await lerResposta(resp);
    txt.value = "";
    if (statusEl) statusEl.textContent = "Recado publicado no mural com carinho!";

    if (typeof carregarMensagens === "function") {
      await carregarMensagens();
    } else {
      const box = elemento("mural-mensagens");
      if (box) {
        const item = document.createElement("div");
        item.className = "ranking-item";
        const nomeSeguro = typeof escapeHtml === "function" ? escapeHtml(dados.autor || autor) : (dados.autor || autor);
        const textoSeguro = typeof escapeHtml === "function" ? escapeHtml(dados.texto || texto) : (dados.texto || texto);
        item.innerHTML = `<strong>${nomeSeguro}</strong><p>${textoSeguro}</p>`;
        box.prepend(item);
      }
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message || "Não foi possível enviar o recado.";
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "DEIXAR RECADO NO MURAL";
    }
  }
}

/*
  CONTAGEM REGRESSIVA (ROLETA) - 13/03/2027
*/
(function iniciarContagemRegressiva() {
  const alvo = new Date("2027-03-13T00:00:00-03:00").getTime();

  const ids = {
    dias: "cd-dias",
    horas: "cd-horas",
    minutos: "cd-minutos",
    segundos: "cd-segundos"
  };

  const ultimoValor = {};

  function atualizarRoleta(id, valor) {
    const el = document.getElementById(id);
    if (!el) return;
    const texto = String(valor).padStart(2, "0");
    if (ultimoValor[id] === texto) return;

    ultimoValor[id] = texto;
    el.textContent = texto;
    el.classList.remove("girando");
    void el.offsetWidth;
    el.classList.add("girando");
  }

  function tick() {
    const agora = Date.now();
    const diff = alvo - agora;
    const msgEl = document.getElementById("cd-mensagem-chegada");

    if (diff <= 0) {
      atualizarRoleta(ids.dias, 0);
      atualizarRoleta(ids.horas, 0);
      atualizarRoleta(ids.minutos, 0);
      atualizarRoleta(ids.segundos, 0);
      if (msgEl) msgEl.classList.remove("hidden");
      return;
    }

    const totalSeg = Math.floor(diff / 1000);
    const dias = Math.floor(totalSeg / 86400);
    const horas = Math.floor((totalSeg % 86400) / 3600);
    const minutos = Math.floor((totalSeg % 3600) / 60);
    const segundos = totalSeg % 60;

    atualizarRoleta(ids.dias, dias);
    atualizarRoleta(ids.horas, horas);
    atualizarRoleta(ids.minutos, minutos);
    atualizarRoleta(ids.segundos, segundos);
  }

  tick();
  setInterval(tick, 1000);
})();

/*
  BOLÃO DA AIMÉE CECÍLIA (Peso, Tamanho e Horário)
*/
function renderizarPalpitesLocais() {
  const box = elemento("bolao-lista");
  if (!box) return;

  let palpites = [];
  try {
    palpites = JSON.parse(localStorage.getItem("aimee_bolao") || "[]");
  } catch {
    palpites = [];
  }

  if (!palpites.length) {
    box.innerHTML = "";
    return;
  }

  box.innerHTML = palpites.map((p) => {
    const seguro = (v) => (typeof escapeHtml === "function" ? escapeHtml(String(v || "")) : String(v || ""));
    return `
      <div class="bolao-item">
        <strong>🎲 ${seguro(p.autor)}</strong>
        <div class="bolao-tags">
          <span class="bolao-tag">⚖️ ${seguro(p.peso)}</span>
          <span class="bolao-tag">📏 ${seguro(p.tamanho)}</span>
          <span class="bolao-tag">⏰ ${seguro(p.hora)}</span>
        </div>
      </div>
    `;
  }).join("");
}

async function enviarPalpiteBolao(event) {
  event.preventDefault();

  const pesoEl = elemento("bolao-peso");
  const tamanhoEl = elemento("bolao-tamanho");
  const horaEl = elemento("bolao-hora");
  const statusEl = elemento("status-bolao");
  const btn = elemento("btn-enviar-bolao");

  const peso = (pesoEl?.value || "").trim();
  const tamanho = (tamanhoEl?.value || "").trim();
  const hora = (horaEl?.value || "").trim();

  if (!peso || !tamanho || !hora) {
    if (statusEl) statusEl.textContent = "Preencha peso, tamanho e horário para registrar seu palpite.";
    return;
  }

  const convidado = JSON.parse(localStorage.getItem("aimee_convidado") || "null");
  const autor = (convidado?.apelido || convidado?.nome || "Convidado").trim();

  if (btn) {
    btn.disabled = true;
    btn.textContent = "SALVANDO...";
  }
  if (statusEl) statusEl.textContent = "";

  const textoMensagem = `🎲 Meu palpite no Bolão da Aimée Cecília: Peso ${peso} | Tamanho ${tamanho} | Horário ${hora}`;

  try {
    await fetch("/api/mensagens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        texto: textoMensagem,
        autor,
        convidadoId: convidado?.id || null
      })
    });

    let palpites = [];
    try {
      palpites = JSON.parse(localStorage.getItem("aimee_bolao") || "[]");
    } catch {
      palpites = [];
    }
    palpites.unshift({ autor, peso, tamanho, hora });
    localStorage.setItem("aimee_bolao", JSON.stringify(palpites.slice(0, 20)));

    renderizarPalpitesLocais();
    if (typeof carregarMensagens === "function") await carregarMensagens();

    if (pesoEl) pesoEl.value = "";
    if (tamanhoEl) tamanhoEl.value = "";
    if (horaEl) horaEl.value = "";
    if (statusEl) statusEl.textContent = "Palpite registrado no Bolão e no Mural de Carinhos! 💖";
  } catch (err) {
    if (statusEl) statusEl.textContent = "Não foi possível salvar agora. Tente novamente.";
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "DEIXAR MEU PALPITE";
    }
  }
}

renderizarPalpitesLocais();

/*
  COMPARTILHAR WHATSAPP E COPIAR LINK
*/
(function configurarShareAimee() {
  const linkWpp = document.getElementById("btn-share-whatsapp");
  if (!linkWpp) return;
  const urlAtual = window.location.origin + "/";
  const texto = `Oi! Veja o cantinho da Aimée Cecília, abra sua cartinha e deixe seu recado ou palpite: ${urlAtual}`;
  linkWpp.href = `https://wa.me/?text=${encodeURIComponent(texto)}`;
})();

async function copiarLinkSite() {
  const url = window.location.origin + "/";
  const statusEl = elemento("status-share");
  const btn = elemento("btn-copiar-link");

  let copiou = false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(url);
      copiou = true;
    } catch {
      copiou = false;
    }
  }

  if (!copiou) {
    const inputTmp = document.createElement("input");
    inputTmp.value = url;
    document.body.appendChild(inputTmp);
    inputTmp.select();
    inputTmp.setSelectionRange(0, 99999);
    try {
      copiou = document.execCommand("copy");
    } catch {
      copiou = false;
    }
    inputTmp.remove();
  }

  if (statusEl) {
    statusEl.textContent = copiou
      ? "Link copiado! Agora é só colar no WhatsApp."
      : `Copie o link: ${url}`;
  }

  if (btn && copiou) {
    const textoOriginal = btn.textContent;
    btn.textContent = "✅ Link copiado!";
    setTimeout(() => {
      btn.textContent = textoOriginal;
    }, 2000);
  }
}


/*
  PRESENTES DIVERTIDOS
*/
/*
  PRESENTES DIVERTIDOS -> CARRINHO / PIX
*/
function escolherPresenteDivertido(nome, preco) {
  const precoNum = Number(
    String(preco ?? "0")
      .replace(/\s+/g, "")
      .replace(/\./g, "")
      .replace(",", ".")
  ) || 0;

  const slug = String(nome || "mimo")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const itemDivertido = {
    id: `divertido-${slug}`,
    nome: `😂 ${nome}`,
    preco: precoNum,
    quantidade: 1,
    categoria: "Presentes Divertidos"
  };

  // Tenta usar um array global de carrinho se existir (ex.: carrinho / itensCarrinho)
  const alvoArray =
    (typeof carrinho !== "undefined" && Array.isArray(carrinho)) ? carrinho :
    (typeof itensCarrinho !== "undefined" && Array.isArray(itensCarrinho)) ? itensCarrinho :
    null;

  if (alvoArray) {
    const existente = alvoArray.find((i) => i && (i.id === itemDivertido.id || i.nome === itemDivertido.nome));
    if (existente) {
      existente.quantidade = (Number(existente.quantidade) || 1) + 1;
    } else {
      alvoArray.push(itemDivertido);
    }
  } else {
    // Fallback em localStorage caso o carrinho use chave propria
    const chave = Object.keys(localStorage).find((k) => /carr/i.test(k)) || "aimee_carrinho";
    let lista = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(chave) || "[]");
      lista = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.itens) ? parsed.itens : []);
    } catch {
      lista = [];
    }
    const existente = lista.find((i) => i && (i.id === itemDivertido.id || i.nome === itemDivertido.nome));
    if (existente) {
      existente.quantidade = (Number(existente.quantidade) || 1) + 1;
    } else {
      lista.push(itemDivertido);
    }
    localStorage.setItem(chave, JSON.stringify(lista));
  }

  if (typeof salvarCarrinho === "function") {
    try { salvarCarrinho(); } catch {}
  }
  if (typeof atualizarCarrinhoUI === "function") {
    try { atualizarCarrinhoUI(); } catch {}
  }
  if (typeof toggleCarrinho === "function") {
    try { toggleCarrinho(true); } catch {
      try { toggleCarrinho(); } catch {}
    }
  }

  const statusEl = elemento("status-divertido");
  const msg = `"${nome}" (R$ ${preco}) foi adicionado ao carrinho! Finalize no Pix quando quiser.`;
  if (statusEl) statusEl.textContent = msg;
}


/*
  PRESENTES DIVERTIDOS -> CARRINHO / PIX
*/
function normalizarPrecoDivertido(preco) {
  if (typeof preco === "number" && Number.isFinite(preco)) return preco;
  const limpo = String(preco ?? "0")
    .replace(/R\$\s*/gi, "")
    .replace(/\s+/g, "")
    .replace(/\.(?=\d{3}(?:\D|$))/g, "")
    .replace(",", ".");
  const n = Number(limpo);
  return Number.isFinite(n) ? n : 0;
}

function escolherPresenteDivertido(nome, preco) {
  const precoNum = normalizarPrecoDivertido(preco);
  const centavos = Math.round(precoNum * 100);

  const slug = String(nome || "mimo")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const itemDivertido = {
    id: `divertido-${slug}`,
    produtoId: `divertido-${slug}`,
    nome: `😂 ${nome}`,
    titulo: `😂 ${nome}`,
    preco: precoNum,
    valor: precoNum,
    precoCentavos: centavos,
    valorCentavos: centavos,
    preco_centavos: centavos,
    quantidade: 1,
    qtd: 1,
    categoria: "Presentes Divertidos",
    tipo: "divertido"
  };

  if (Array.isArray(carrinho)) {
    const existente = carrinho.find((i) => i && (i.id === itemDivertido.id || i.nome === itemDivertido.nome));
    if (existente) {
      existente.quantidade = (Number(existente.quantidade) || 1) + 1;
      existente.qtd = existente.quantidade;
      existente.preco = precoNum;
      existente.valor = precoNum;
      existente.precoCentavos = centavos;
      existente.valorCentavos = centavos;
      existente.preco_centavos = centavos;
    } else {
      carrinho.push(itemDivertido);
    }
  }

  if (typeof salvarCarrinho === "function") {
    salvarCarrinho();
  } else if (typeof atualizarCarrinhoUI === "function") {
    atualizarCarrinhoUI();
  }

  if (typeof toggleCarrinho === "function") {
    try { toggleCarrinho(true); } catch {
      try { toggleCarrinho(); } catch {}
    }
  }

  const statusEl = elemento("status-divertido");
  const msg = `"${nome}" (${moeda(precoNum)}) foi adicionado ao carrinho!`;
  if (statusEl) statusEl.textContent = msg;
}
