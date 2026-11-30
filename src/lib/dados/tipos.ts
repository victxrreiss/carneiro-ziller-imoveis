// Registros do domínio, como o site e o painel os enxergam. As tabelas ficam em
// ./esquema.ts; a camada de dados (lib/painel, lib/imoveis) converte entre os dois.
// O site só enxerga imóveis publicados ou indisponíveis.

export type Finalidade = "venda" | "locacao";

export type SituacaoImovel = "rascunho" | "publicado" | "indisponivel";

export type Papel = "admin" | "corretor";

export type SituacaoUsuario = "ativo" | "pendente" | "desativado";

export type FotoRegistro = {
  /** Id da foto (uuid). */
  id: string;
  /** URL pública da foto no armazenamento. */
  src: string;
  alt: string;
  largura: number;
  altura: number;
};

export type RegistroImovel = {
  /** Código em minúsculas, usado na URL (`/imovel/cz1009`). */
  id: string;
  codigo: string;
  /** Rascunho pode ficar sem os campos obrigatórios. */
  finalidade: Finalidade | null;
  /** Marcação independente da finalidade (filtro Lançamentos do site). */
  lancamento: boolean;
  tipo: string | null;
  titulo: string;
  bairro: string;
  cidade: string;
  uf: string;
  valor: number | null;
  area: number | null;
  quartos: number | null;
  vagas: number | null;
  banheiros: number | null;
  suites: number | null;
  areaTotal: number | null;
  condominio: number | null;
  /** Anual. */
  iptu: number | null;
  valorLocacao: number | null;
  /** Chaves de `lib/imoveis/caracteristicas.ts`. */
  caracteristicas: string[];
  andar: number | null;
  anoConstrucao: number | null;
  empreendimento: string | null;
  endereco: string | null;
  numero: string | null;
  complemento: string | null;
  cep: string | null;
  /** Referência na Loft, quando o imóvel veio da importação. */
  referenciaLoft: string | null;
  /** Parágrafos separados por linha em branco. */
  descricao: string;
  /** Em ordem; a primeira é a capa. */
  fotos: FotoRegistro[];
  situacao: SituacaoImovel;
  responsavelId: string;
  criadoEm: string;
  alteradoEm: string;
  alteradoPorId: string;
  /** Primeira publicação. Não muda em edições: ordena as seções automáticas da Home. */
  publicadoEm: string | null;
};

export type RegistroUsuario = {
  id: string;
  nome: string;
  email: string;
  papel: Papel;
  situacao: SituacaoUsuario;
  /** argon2id (`$argon2id$...`); nulo enquanto o convite não for aceito. */
  senhaHash: string | null;
  ultimoAcesso: string | null;
  conviteEnviadoEm: string | null;
  /** Senha provisória: precisa ser trocada no primeiro acesso. */
  trocarSenha: boolean;
  senhaProvisoriaExpiraEm: string | null;
  /** Vê captador e proprietário de todos os imóveis (permissão dada pelo ADMIN). */
  veDadosInternos: boolean;
};

export type TipoToken = "convite" | "redefinicao";

/** Por que um imóvel saiu dos destaques da página inicial (aviso ao ADMIN). */
export type AvisoDestaque = {
  porId: string;
  codigo: string;
  titulo: string;
  motivo: "indisponivel" | "rascunho" | "excluido" | "desmarcado";
  em: string;
};
