// ===================== LOGIN / ADMIN =====================
const ADMIN_USER = "admin";
const ADMIN_PASS = "comparecidades2024";

function abrirLogin() { document.getElementById('loginOverlay').style.display='flex'; document.getElementById('loginError').classList.add('hidden'); document.getElementById('loginUser').value=''; document.getElementById('loginPass').value=''; }
function fecharLogin() { document.getElementById('loginOverlay').style.display='none'; }
function fazerLogin() {
    const u = document.getElementById('loginUser').value.trim();
    const p = document.getElementById('loginPass').value;
    if (u===ADMIN_USER && p===ADMIN_PASS) {
        fecharLogin();
        abrirAdmin();
    } else {
        document.getElementById('loginError').classList.remove('hidden');
    }
}
function abrirAdmin() {
    document.getElementById('adminOverlay').style.display='block';
    abrirAba('banners');
    carregarStatsAdmin();
    carregarHistoricoIA();
}
function fecharAdmin() {
    document.getElementById('adminOverlay').style.display='none';
    renderizarBanners();
}
function abrirAba(aba) {
    ['banners','ia','stats'].forEach(a => {
        document.getElementById('aba'+a).classList.toggle('hidden', a!==aba);
        const tab = document.getElementById('tab'+a.charAt(0).toUpperCase()+a.slice(1));
        if (tab) { tab.className = a===aba ? 'admin-tab active flex-1 py-2.5 px-4 rounded-lg text-xs font-bold flex items-center justify-center gap-2 cursor-pointer' : 'admin-tab flex-1 py-2.5 px-4 rounded-lg text-xs font-bold flex items-center justify-center gap-2 text-slate-500 cursor-pointer hover:bg-slate-50'; }
    });
    if (aba==='stats') carregarStatsAdmin();
    if (aba==='ia')    carregarHistoricoIA();
}
