// Tabelas do banco (PostgreSQL). Espelha src/lib/dados/tipos.ts; as migrations
// SQL em drizzle/ são geradas daqui com `npm run db:gerar`.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { AvisoDestaque } from "./tipos";

const momento = (nome: string) => timestamp(nome, { withTimezone: true, mode: "date" });

export const papelEnum = pgEnum("papel", ["admin", "corretor"]);
export const situacaoUsuarioEnum = pgEnum("situacao_usuario", ["ativo", "pendente", "desativado"]);
export const situacaoImovelEnum = pgEnum("situacao_imovel", ["rascunho", "publicado", "indisponivel"]);
export const finalidadeEnum = pgEnum("finalidade", ["venda", "locacao"]);
export const tipoTokenEnum = pgEnum("tipo_token", ["convite", "redefinicao"]);

/** Código dos imóveis: `CZ` + número, a partir de 1001. Sem corrida, ao contrário de `max + 1`. */
export const codigoImovelSeq = pgSequence("imovel_codigo_seq", { startWith: 1001, minValue: 1 });

export const usuarios = pgTable(
  "usuarios",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    nome: text("nome").notNull(),
    email: text("email").notNull().unique(),
    papel: papelEnum("papel").notNull().default("corretor"),
    situacao: situacaoUsuarioEnum("situacao").notNull().default("pendente"),
    /** Nulo até o convite ser aceito. */
    senhaHash: text("senha_hash"),
    ultimoAcesso: momento("ultimo_acesso"),
    conviteEnviadoEm: momento("convite_enviado_em"),
    /** Senha provisória (ex.: criada pela importação): obriga a trocar no primeiro acesso. */
    trocarSenha: boolean("trocar_senha").notNull().default(false),
    /** ADMIN: recebe por e-mail os contatos de todos os imóveis (configurável; o responsável sempre recebe os do imóvel dele). */
    recebeContatos: boolean("recebe_contatos").notNull().default(true),
    /** Corretor que vê e edita captador e proprietário de todos os imóveis, não só dos que é responsável. */
    veDadosInternos: boolean("ve_dados_internos").notNull().default(false),
    senhaProvisoriaExpiraEm: momento("senha_provisoria_expira_em"),
    criadoEm: momento("criado_em").notNull().defaultNow(),
  },
  (t) => [
    // Pode haver mais de um ADMIN (decisão do usuário, 24/11/2026; o índice usuarios_um_admin saiu na 0004).
    check("usuarios_email_minusculo", sql`${t.email} = lower(${t.email})`),
  ],
);

export const imoveis = pgTable(
  "imoveis",
  {
    /** Código em minúsculas, usado na URL (`/imovel/cz1009`). */
    id: text("id").primaryKey(),
    codigo: text("codigo").notNull().unique(),
    finalidade: finalidadeEnum("finalidade"),
    lancamento: boolean("lancamento").notNull().default(false),
    tipo: text("tipo"),
    titulo: text("titulo").notNull().default(""),
    bairro: text("bairro").notNull().default(""),
    cidade: text("cidade").notNull().default(""),
    uf: text("uf").notNull().default("MG"),
    valor: bigint("valor", { mode: "number" }),
    area: integer("area"),
    quartos: integer("quartos"),
    vagas: integer("vagas"),
    banheiros: integer("banheiros"),
    suites: integer("suites"),
    areaTotal: integer("area_total"),
    condominio: bigint("condominio", { mode: "number" }),
    /** Anual. */
    iptu: bigint("iptu", { mode: "number" }),
    valorLocacao: bigint("valor_locacao", { mode: "number" }),
    /** Chaves de `lib/imoveis/caracteristicas.ts`. */
    caracteristicas: text("caracteristicas").array().notNull().default(sql`'{}'::text[]`),
    andar: integer("andar"),
    anoConstrucao: integer("ano_construcao"),
    empreendimento: text("empreendimento"),
    endereco: text("endereco"),
    numero: text("numero"),
    complemento: text("complemento"),
    cep: text("cep"),
    /** Referência do imóvel na Loft; liga a ficha à importação. */
    referenciaLoft: text("referencia_loft").unique(),
    descricao: text("descricao").notNull().default(""),
    situacao: situacaoImovelEnum("situacao").notNull().default("rascunho"),
    responsavelId: uuid("responsavel_id")
      .notNull()
      .references(() => usuarios.id),
    criadoEm: momento("criado_em").notNull().defaultNow(),
    alteradoEm: momento("alterado_em").notNull().defaultNow(),
    alteradoPorId: uuid("alterado_por_id")
      .notNull()
      .references(() => usuarios.id),
    /** Primeira publicação; não muda em edições. */
    publicadoEm: momento("publicado_em"),
  },
  (t) => [index("imoveis_situacao").on(t.situacao), index("imoveis_responsavel").on(t.responsavelId)],
);

/**
 * Dados internos do imóvel (captação e proprietário): só o ADMIN e o responsável veem e editam,
 * no painel. Ficam fora de `imoveis` de propósito: o catálogo público nunca lê esta tabela.
 */
export const imovelInterno = pgTable("imovel_interno", {
  imovelId: text("imovel_id")
    .primaryKey()
    .references(() => imoveis.id, { onDelete: "cascade" }),
  /** Quem captou, quando é usuário do painel. */
  captadorId: uuid("captador_id").references(() => usuarios.id, { onDelete: "set null" }),
  /** Quem captou, quando é alguém de fora (parceiro, indicação). */
  captadorNome: text("captador_nome"),
  proprietarioNome: text("proprietario_nome"),
  proprietarioTelefone: text("proprietario_telefone"),
  proprietarioEmail: text("proprietario_email"),
  proprietarioObs: text("proprietario_obs"),
  alteradoEm: momento("alterado_em").notNull().defaultNow(),
  alteradoPorId: uuid("alterado_por_id").references(() => usuarios.id, { onDelete: "set null" }),
});

export const fotos = pgTable(
  "fotos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Chave do objeto no bucket. */
    chave: text("chave").notNull().unique(),
    tipo: text("tipo").notNull(),
    tamanho: integer("tamanho").notNull(),
    largura: integer("largura").notNull(),
    altura: integer("altura").notNull(),
    enviadoPorId: uuid("enviado_por_id")
      .notNull()
      .references(() => usuarios.id),
    confirmada: boolean("confirmada").notNull().default(false),
    criadoEm: momento("criado_em").notNull().defaultNow(),
  },
  (t) => [index("fotos_limpeza").on(t.confirmada, t.criadoEm)],
);

export const imovelFotos = pgTable(
  "imovel_fotos",
  {
    imovelId: text("imovel_id")
      .notNull()
      .references(() => imoveis.id, { onDelete: "cascade" }),
    fotoId: uuid("foto_id")
      .notNull()
      .unique()
      .references(() => fotos.id),
    /** 0 é a capa. */
    ordem: integer("ordem").notNull(),
    alt: text("alt").notNull().default(""),
  },
  (t) => [primaryKey({ columns: [t.imovelId, t.fotoId] }), index("imovel_fotos_ordem").on(t.imovelId, t.ordem)],
);

/** Controle da importação da Loft: o que veio de lá, para reimportar sem sobrescrever edições. */
export const importacaoLoft = pgTable("importacao_loft", {
  referencia: text("referencia").primaryKey(),
  imovelId: text("imovel_id").references(() => imoveis.id, { onDelete: "set null" }),
  /** Snapshot dos campos vindos da Loft. */
  valores: jsonb("valores").$type<Record<string, unknown>>().notNull(),
  /** URLs de origem das fotos, em ordem. */
  fotosOrigem: jsonb("fotos_origem").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  /** Ids das fotos importadas, em ordem. */
  fotoIds: jsonb("foto_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  importadoEm: momento("importado_em").notNull(),
});

export const sessoes = pgTable("sessoes", {
  /** SHA-256 do token do cookie; o token nunca é gravado. */
  tokenHash: text("token_hash").primaryKey(),
  usuarioId: uuid("usuario_id")
    .notNull()
    .references(() => usuarios.id, { onDelete: "cascade" }),
  criadaEm: momento("criada_em").notNull().defaultNow(),
  usadaEm: momento("usada_em").notNull().defaultNow(),
});

export const tokensSenha = pgTable(
  "tokens_senha",
  {
    tokenHash: text("token_hash").primaryKey(),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => usuarios.id, { onDelete: "cascade" }),
    tipo: tipoTokenEnum("tipo").notNull(),
    criadoEm: momento("criado_em").notNull().defaultNow(),
    expiraEm: momento("expira_em").notNull(),
    usado: boolean("usado").notNull().default(false),
  },
  (t) => [index("tokens_senha_usuario").on(t.usuarioId)],
);

export const tentativasLogin = pgTable("tentativas_login", {
  email: text("email").primaryKey(),
  falhas: integer("falhas").notNull().default(0),
  bloqueadoAte: momento("bloqueado_ate"),
});

/** Linha única (`id = 1`): o aviso ao ADMIN quando um destaque sai da lista sem ele desmarcar. */
export const configuracaoSite = pgTable(
  "configuracao_site",
  {
    id: integer("id").primaryKey().default(1),
    /**
     * OBSOLETA (era a "Oportunidade de hoje"): nenhum código lê nem grava. Fica no esquema só para o
     * container da versão anterior continuar funcionando durante o deploy (expand/contract). Sai
     * numa migração futura, com um DROP, quando nenhum container antigo puder mais rodar.
     */
    oportunidadeId: text("oportunidade_id").references(() => imoveis.id, { onDelete: "set null" }),
    aviso: jsonb("aviso").$type<AvisoDestaque>(),
  },
  (t) => [check("configuracao_site_unica", sql`${t.id} = 1`)],
);

/** Imóveis em destaque na página inicial, na ordem que o ADMIN escolheu (`ordem` crescente). */
export const destaquesHome = pgTable("destaques_home", {
  imovelId: text("imovel_id")
    .primaryKey()
    .references(() => imoveis.id, { onDelete: "cascade" }),
  ordem: integer("ordem").notNull(),
  marcadoEm: momento("marcado_em").notNull().defaultNow(),
});

/** Interesses (leads) enviados pelo formulário do imóvel no site. */
export const interesses = pgTable(
  "interesses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nulo se o imóvel for excluído depois; o código fica para referência. */
    imovelId: text("imovel_id").references(() => imoveis.id, { onDelete: "set null" }),
    codigo: text("codigo").notNull(),
    nome: text("nome").notNull(),
    telefone: text("telefone").notNull(),
    email: text("email").notNull(),
    observacoes: text("observacoes").notNull().default(""),
    origem: text("origem").notNull().default("site"),
    url: text("url").notNull().default(""),
    criadoEm: momento("criado_em").notNull().defaultNow(),
    /**
     * Envio ao GranCRM (src/lib/interesse/crm.ts): `pendente` até o CRM aceitar (`enviado`);
     * `erro` quando o CRM recusou os dados ou acabaram as tentativas; `anterior` nos leads
     * de antes da integração, que não são enviados sozinhos.
     */
    crmSituacao: text("crm_situacao", { enum: ["pendente", "enviado", "erro", "anterior"] }).notNull().default("pendente"),
    crmLeadId: text("crm_lead_id"),
    /** O número do negócio na tela do CRM (#716). */
    crmLeadNumero: integer("crm_lead_numero"),
    crmTentativas: integer("crm_tentativas").notNull().default(0),
    /** Próxima tentativa; também serve de trava enquanto um envio está em andamento. */
    crmTentarEm: momento("crm_tentar_em"),
    crmErro: text("crm_erro"),
  },
  (t) => [index("interesses_imovel").on(t.imovelId), index("interesses_criado_em").on(t.criadoEm), index("interesses_crm_pendentes").on(t.crmSituacao, t.crmTentarEm)],
);

/**
 * Imóveis enviados ao GranCRM como produtos (src/lib/integracoes/produtos.ts). Chave pelo código, sem FK:
 * a linha fica depois que o imóvel é excluído, para desativar o produto no CRM.
 */
export const crmProdutos = pgTable("crm_produtos", {
  codigo: text("codigo").primaryKey(),
  /** Id do produto no CRM; nulo até o primeiro envio dar certo. */
  produtoId: text("produto_id"),
  /** Hash do último corpo aceito pelo CRM: igual ao atual, não reenvia. "removido" depois de desativar um excluído. */
  hash: text("hash"),
  sincronizadoEm: momento("sincronizado_em"),
  tentativas: integer("tentativas").notNull().default(0),
  tentarEm: momento("tentar_em"),
  erro: text("erro"),
});

/** Limite de envios por janela (ex.: formulário público por IP). A chave guarda só o hash do IP. */
export const limitesEnvio = pgTable("limites_envio", {
  chave: text("chave").primaryKey(),
  contagem: integer("contagem").notNull().default(0),
  janelaAte: momento("janela_ate").notNull(),
});
