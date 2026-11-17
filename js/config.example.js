// ===================== CONFIGURAÇÃO (EXEMPLO) =====================
// Copie este arquivo para js/config.js e preencha com os dados do seu projeto.
// Onde pegar no painel do Supabase:
//   Project Settings → API (ou "Connect" no topo do painel)
//     • Project URL ............ supabaseUrl
//     • Publishable key ........ supabaseKey  (começa com sb_publishable_…)
//       (ou a "anon public" key, se o projeto ainda usa as chaves legadas)
//
// Estas duas informações são PÚBLICAS: vão para o navegador de qualquer
// visitante, e a proteção dos dados é feita pelo RLS no banco.
// NUNCA coloque aqui a service_role / secret key nem a chave da API do Claude.
window.CC_CONFIG = {
    supabaseUrl: 'https://SEU-PROJETO.supabase.co',
    supabaseKey: 'sb_publishable_COLE-AQUI'
};
