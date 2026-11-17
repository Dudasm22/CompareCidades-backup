// ===================== CLIENTE SUPABASE (único) =====================
// Usa window.supabase (supabase-js via CDN) e window.CC_CONFIG (js/config.js).
// Se a configuração estiver faltando, sb fica null e o site mostra um aviso.
let CC_ERRO_CONFIG = null;

const sb = (function criarClienteSupabase() {
    const cfg = window.CC_CONFIG || {};
    const url = String(cfg.supabaseUrl || '');
    const key = String(cfg.supabaseKey || '');
    if (!url || !key || url.includes('SEU-PROJETO') || key.includes('COLE-AQUI')) {
        CC_ERRO_CONFIG = 'Banco de dados não configurado: preencha a URL e a chave pública do Supabase em js/config.js.';
        return null;
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
        CC_ERRO_CONFIG = 'Não foi possível carregar a biblioteca do Supabase. Verifique sua conexão.';
        return null;
    }
    return window.supabase.createClient(url, key);
})();
