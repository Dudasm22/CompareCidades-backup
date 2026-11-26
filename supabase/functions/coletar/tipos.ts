// Tipos compartilhados da Edge Function "coletar".
// Só anotações de tipo (sem enum/namespace): o mesmo código roda no Deno (Supabase)
// e no Node (testes locais com `node --test`).

export type TipoIndicador = 'numero' | 'moeda' | 'percentual' | 'posicao' | 'texto' | 'faixa';

export type Indicador = {
  chave: string;
  nome: string;
  unidade: string;
  tipo: TipoIndicador;
  instrucao: string | null;
  fonte_sugerida: string | null;
  faixa_min: number | null;
  faixa_max: number | null;
  tema: string;
  valor_atual: string | null;
  fonte_gratuita: boolean;
};

export type Contexto = {
  municipio: { id: number; nome: string; uf: string; estado: string; populacao: number | null; capital: boolean };
  grupo: { id: number; chave: string; nome: string; limite_gasto_usd: number; limite_variacao_pct: number };
  indicadores: Indicador[];
};

// O que a IA devolve por indicador (já normalizado por prompt.ts)
export type ItemColetado = {
  chave: string;
  valor_num: number | null;
  valor_texto: string | null;
  unidade: string | null;
  fonte_nome: string | null;
  fonte_url: string | null;
  data_referencia: string | null;
  confianca: number | null;
};

export type Uso = { buscas: number; tokens_entrada: number; tokens_saida: number };

export type RespostaTema = { itens: unknown[]; uso: Uso; texto_bruto?: string };

// Uma combinação "busca + modelo" pronta para coletar um tema de uma cidade
export type Estrategia = {
  busca: string;   // chave do provedor de busca (tabela de preços)
  modelo: string;  // modelo que lê/extrai (tabela de preços)
  coletarTema(ctx: Contexto, indicadores: Indicador[], maxBuscas: number): Promise<RespostaTema>;
};

export type ResultadoBusca = { titulo: string; url: string; trecho: string; data?: string | null };

// Provedor só de busca (Serper, Brave, Tavily, Exa)
export type Buscador = {
  nome: string;
  buscar(consulta: string, quantidade: number): Promise<ResultadoBusca[]>;
};

// Modelo que lê texto e devolve JSON (Claude, Gemini)
export type Extrator = {
  modelo: string;
  extrair(sistema: string, usuario: string): Promise<{ texto: string; tokens_entrada: number; tokens_saida: number }>;
};

// Acesso ao banco: só funções (RPC) com a service_role
export type Banco = {
  rpc<T = unknown>(funcao: string, args?: Record<string, unknown>): Promise<T>;
};

export type Precos = {
  busca?: Record<string, { usd_por_mil?: number; gratis_mes?: number }>;
  modelos?: Record<string, { entrada_usd_por_milhao?: number; saida_usd_por_milhao?: number }>;
};

export type ConfigColeta = {
  busca: string;
  modelo: string;
  max_buscas_por_cidade?: number;
  max_buscas_por_tema?: number;
  resultados_por_busca?: number;
  itens_por_execucao?: number;
  limite_gasto_mensal_usd?: number;
  temas_em_paralelo?: number;
  tempo_max_execucao_s?: number;
  claude_web_search_versao?: string;
  piloto_combinacoes?: { rotulo?: string; busca: string; modelo: string }[];
};

export type ConfigBanco = {
  ativa: boolean;
  coleta_ia: ConfigColeta;
  precos: Precos;
  fila: Record<string, unknown>;
  buscas_mes: Record<string, number>;
  gasto_mes_usd: number;
};
