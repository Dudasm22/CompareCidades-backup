// ===================== LOGIN / ADMIN (Supabase Auth) =====================
// Login por e-mail e senha. Só entra no painel quem está na tabela public.admins.
async function usuarioEhAdmin() {
    const { data, error } = await sb.rpc('is_admin');
    return !error && data === true;
}

function mostrarErroLogin(texto) {
    const el = document.getElementById('loginError');
    el.textContent = texto;
    el.classList.remove('hidden');
}

async function abrirLogin() {
    if (!sb) { alert(CC_ERRO_CONFIG); return; }
    // Já logado como admin: abre direto
    try {
        const { data: { session } } = await sb.auth.getSession();
        if (session && await usuarioEhAdmin()) { abrirAdmin(); return; }
    } catch (e) {}
    document.getElementById('loginOverlay').style.display='flex';
    document.getElementById('loginError').classList.add('hidden');
    document.getElementById('loginUser').value='';
    document.getElementById('loginPass').value='';
}
function fecharLogin() { document.getElementById('loginOverlay').style.display='none'; }

async function fazerLogin() {
    const email = document.getElementById('loginUser').value.trim();
    const senha = document.getElementById('loginPass').value;
    const btn = document.getElementById('btnLogin');
    document.getElementById('loginError').classList.add('hidden');
    if (!email || !senha) { mostrarErroLogin('Informe e-mail e senha.'); return; }

    btn.disabled = true;
    try {
        const { error } = await sb.auth.signInWithPassword({ email, password: senha });
        if (error) { mostrarErroLogin('E-mail ou senha incorretos.'); return; }
        if (!(await usuarioEhAdmin())) {
            await sb.auth.signOut();
            mostrarErroLogin('Este usuário não tem acesso de administrador.');
            return;
        }
        fecharLogin();
        abrirAdmin();
    } catch (e) {
        mostrarErroLogin('Não foi possível entrar. Tente de novo.');
    } finally {
        btn.disabled = false;
    }
}

async function sairAdmin() {
    try { await sb.auth.signOut(); } catch (e) {}
    fecharAdmin();
}

// O painel aberto e a aba ficam no endereço (#admin/banners, #admin/ia…): ao recarregar a
// página, restaurarAdmin() reabre no mesmo lugar se a sessão de admin ainda vale.
const ABAS_ADMIN = ['banners','ia','stats','revisao','piloto'];

function marcarEnderecoAdmin(aba) {
    const novo = aba ? '#admin/' + aba : location.pathname + location.search;
    try { history.replaceState(null, '', novo); } catch (e) {}
}

function abaAdminNoEndereco() {
    const m = location.hash.match(/^#admin(?:\/(\w+))?$/);
    if (!m) return null;
    return ABAS_ADMIN.includes(m[1]) ? m[1] : 'banners';
}

async function restaurarAdmin() {
    const aba = abaAdminNoEndereco();
    if (!aba || !sb) return false;
    try {
        const { data: { session } } = await sb.auth.getSession();
        if (session && await usuarioEhAdmin()) { abrirAdmin(aba); return true; }
    } catch (e) {}
    marcarEnderecoAdmin(null);   // sessão expirou: fica no site
    return false;
}

function abrirAdmin(aba = 'banners') {
    document.getElementById('adminOverlay').style.display='block';
    abrirAba(aba);
}
function fecharAdmin() {
    document.getElementById('adminOverlay').style.display='none';
    marcarEnderecoAdmin(null);
    renderizarBanners();
}
function abrirAba(aba) {
    marcarEnderecoAdmin(aba);
    ABAS_ADMIN.forEach(a => {
        document.getElementById('aba'+a).classList.toggle('hidden', a!==aba);
        const tab = document.getElementById('tab'+(a==='ia' ? 'IA' : a.charAt(0).toUpperCase()+a.slice(1)));
        if (tab) { tab.className = a===aba ? 'admin-tab active flex-1 py-2.5 px-4 rounded-lg text-xs font-bold flex items-center justify-center gap-2 cursor-pointer' : 'admin-tab flex-1 py-2.5 px-4 rounded-lg text-xs font-bold flex items-center justify-center gap-2 text-slate-500 cursor-pointer hover:bg-slate-50'; }
    });
    if (aba==='stats') carregarStatsAdmin();
    if (aba==='ia')    { carregarHistoricoIA(); carregarColetaAdmin(); prepararExportacao(); }
    if (aba==='revisao') carregarRevisao();
    if (aba==='piloto')  carregarPiloto();
    if (aba==='banners') carregarBannersAdmin();
}
