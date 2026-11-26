// Edge Function "coletar" — coleta com IA (Supabase, Deno).
//
// Quem pode chamar:
//   - o pg_cron (via pg_net), com o header x-coleta-segredo = secret COLETA_SEGREDO;
//   - o painel, com o login de um admin (Authorization: Bearer <token do usuário>).
// O navegador nunca fala com a IA: só esta função, com a service_role do próprio Supabase.
//
// Corpo (JSON):
//   {"modo":"fila"}                    → processa um lote da fila_coleta (padrão)
//   {"modo":"piloto","rodada":123}     → roda tarefas do piloto (não publica)
//
// Secrets (Supabase → Edge Functions → Secrets): COLETA_SEGREDO, ANTHROPIC_API_KEY,
// GEMINI_API_KEY, SERPER_API_KEY (só os dos provedores que você usar).
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY o Supabase já fornece.
//
// Deploy: supabase functions deploy coletar --no-verify-jwt
//   (sem verificação automática de JWT porque o pg_cron chama com o segredo; a função
//    confere o segredo ou o login de admin por conta própria.)
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import Anthropic from 'npm:@anthropic-ai/sdk@1.14.0';
import { criarEstrategia, type Dependencias } from './provedores.ts';
import { processarFila, processarPiloto } from './nucleo.ts';
import type { Banco } from './tipos.ts';

const URL_SUPABASE = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const SEGREDO = Deno.env.get('COLETA_SEGREDO') ?? '';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function responder(status: number, corpo: unknown) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function iguaisSemVazarTempo(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return dif === 0;
}

const supa = createClient(URL_SUPABASE, SERVICE_ROLE, { auth: { persistSession: false, autoRefreshToken: false } });

const banco: Banco = {
  async rpc<T>(funcao: string, args?: Record<string, unknown>): Promise<T> {
    const { data, error } = await supa.rpc(funcao, args ?? {});
    if (error) throw new Error(`${funcao}: ${error.message}`);
    return data as T;
  },
};

async function autorizado(req: Request): Promise<boolean> {
  if (SEGREDO && iguaisSemVazarTempo(req.headers.get('x-coleta-segredo') ?? '', SEGREDO)) return true;
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token || token === SERVICE_ROLE) return false;
  const { data, error } = await supa.auth.getUser(token);
  if (error || !data?.user) return false;
  const { data: adm } = await supa.from('admins').select('user_id').eq('user_id', data.user.id).maybeSingle();
  return !!adm;
}

function dependencias(cfg: { claude_web_search_versao?: string; resultados_por_busca?: number }): Dependencias {
  const chaves = {
    ANTHROPIC_API_KEY: Deno.env.get('ANTHROPIC_API_KEY'),
    GEMINI_API_KEY: Deno.env.get('GEMINI_API_KEY'),
    SERPER_API_KEY: Deno.env.get('SERPER_API_KEY'),
    BRAVE_API_KEY: Deno.env.get('BRAVE_API_KEY'),
    TAVILY_API_KEY: Deno.env.get('TAVILY_API_KEY'),
    EXA_API_KEY: Deno.env.get('EXA_API_KEY'),
  };
  return {
    chaves,
    // SDK oficial; maxRetries cobre 429/5xx/erros de rede com espera crescente
    anthropic: chaves.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: chaves.ANTHROPIC_API_KEY, maxRetries: 3 }) : undefined,
    resultadosPorBusca: cfg.resultados_por_busca,
    claudeWebSearchVersao: cfg.claude_web_search_versao,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder(405, { erro: 'use POST' });
  if (!URL_SUPABASE || !SERVICE_ROLE) return responder(500, { erro: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ausentes' });
  if (!(await autorizado(req))) return responder(401, { erro: 'não autorizado' });

  const corpo = await req.json().catch(() => ({})) as { modo?: string; rodada?: number };
  try {
    const cfg = await banco.rpc<{ coleta_ia: Record<string, unknown> }>('coleta_config');
    const d = dependencias(cfg.coleta_ia as { claude_web_search_versao?: string; resultados_por_busca?: number });
    const deps = { banco, criarEstrategia: (b: string, m: string) => criarEstrategia(b, m, d), log: console.log };

    if (corpo.modo === 'piloto') {
      if (!Number.isInteger(corpo.rodada)) return responder(400, { erro: 'informe "rodada"' });
      return responder(200, await processarPiloto(deps, corpo.rodada as number));
    }
    return responder(200, await processarFila(deps));
  } catch (e) {
    console.error(e);
    return responder(500, { erro: e instanceof Error ? e.message : String(e) });
  }
});
