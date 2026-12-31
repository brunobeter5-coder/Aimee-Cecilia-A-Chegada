import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, "../shopping.db");
export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS convidados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    apelido TEXT,
    token TEXT UNIQUE NOT NULL,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS produtos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT UNIQUE NOT NULL,
    categoria TEXT NOT NULL,
    descricao TEXT,
    preco REAL NOT NULL,
    coletivo INTEGER DEFAULT 0,
    arrecadado REAL DEFAULT 0,
    imagem TEXT,
    ativo INTEGER DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS pedidos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    convidado_id INTEGER NOT NULL,
    total REAL NOT NULL,
    status TEXT DEFAULT 'pendente',
    mp_payment_id TEXT,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (convidado_id) REFERENCES convidados(id)
  );

  CREATE TABLE IF NOT EXISTS itens_pedido (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER NOT NULL,
    produto_id INTEGER NOT NULL,
    quantidade INTEGER NOT NULL,
    valor_unitario REAL NOT NULL,
    FOREIGN KEY (pedido_id) REFERENCES pedidos(id),
    FOREIGN KEY (produto_id) REFERENCES produtos(id)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_produtos_nome_unique ON produtos(nome);
`);

const catalogoInicial = [
  ["Fralda Pampers Confort Sec Mega P (50 un.)", "Fraldas", "Pacote mega com absorção até 12h.", 81.90, 0, "/img/pampers-confort-sec.jpg"],
  ["Fralda Pampers Confort Sec Mega M", "Fraldas", "Pacote mega com absorção até 12h (tamanho M).", 81.90, 0, "/img/pampers-confort-sec.jpg"],
  ["Fralda Pampers Confort Sec Mega G", "Fraldas", "Pacote mega com absorção até 12h (tamanho G).", 84.90, 0, "/img/pampers-confort-sec.jpg"],
  ["Fralda Pampers Confort Sec Mega GG", "Fraldas", "Pacote mega com absorção até 12h (tamanho GG).", 89.90, 0, "/img/pampers-confort-sec.jpg"],
  ["Berço (Enxoval da Aimée Cecília)", "Quarto", "Único item que falta do enxoval da nossa princesa.", 399.00, 1, "/img/estoque-coletivo.jpg"],
  ["Fórmula Infantil NAN Supreme Pro 1 (800g)", "Alimentação", "Fórmula infantil de 0 a 6 meses.", 138.99, 0, "/img/nan-supreme-1.jpg"],
  ["Sabonete Líquido Johnson's Baby 400ml", "Banho & Limpeza", "Cabeça aos pés, fórmula suave.", 44.99, 0, "/img/johnsons-sabonete.jpg"],
  ["Kit Banho Granado Bebê (Shampoo, Talco e Sab.)", "Banho & Limpeza", "Conjunto tradicional para banho e pós-banho.", 133.90, 0, "/img/granado-kit-banho.jpg"],
  ["Colônia Infantil Granado Bebê", "Perfumaria", "Perfume suave para recém-nascida.", 79.90, 0, "/img/granado-colonia.jpg"],
  ["Pomada Preventiva de Assaduras", "Higiene", "Barreira protetora diária para trocas.", 69.90, 0, "/img/bepantol-baby.jpg"],
  ["Estoque Enxoval Fraldas + NAN (Coletivo)", "Coletivo", "Meta coletiva para os primeiros meses da Aimée.", 1200.00, 1, "/img/estoque-coletivo.jpg"]
];

const upsertProduto = db.prepare(`
  INSERT INTO produtos (nome, categoria, descricao, preco, coletivo, arrecadado, imagem, ativo)
  VALUES (?, ?, ?, ?, ?, 0, ?, 1)
  ON CONFLICT(nome) DO UPDATE SET
    categoria = excluded.categoria,
    descricao = excluded.descricao,
    preco = excluded.preco,
    coletivo = excluded.coletivo,
    imagem = excluded.imagem,
    ativo = 1
`);

for (const item of catalogoInicial) {
  upsertProduto.run(...item);
}