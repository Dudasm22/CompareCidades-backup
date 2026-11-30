// ===================== INIT =====================
window.onload = async function() {
    renderizarBanners();
    inicializarTabelaMestre();               // "Carregando dados…"

    if (!sb) {
        estado.erro = CC_ERRO_CONFIG;
        inicializarTabelaMestre();
        return;
    }

    // recarregou com o painel aberto (#admin/…): reabre o painel em vez de voltar ao site
    const voltouAoAdmin = abaAdminNoEndereco() ? restaurarAdmin() : Promise.resolve(false);
    if (!abaAdminNoEndereco()) registrarAcesso();   // recarregar o painel não conta como visita
    try {
        await carregarCatalogo();
        popularUFs();
    } catch (e) {
        console.error('CompareCidades: falha ao carregar o catálogo', e);
        estado.erro = 'Não foi possível carregar os dados do banco. Tente recarregar a página.';
    }
    inicializarTabelaMestre();               // "Escolha uma cidade…"
    // a aba de exportação precisa da lista de UFs, que só chega com o catálogo
    if (await voltouAoAdmin && abaAdminNoEndereco() === 'ia') prepararExportacao();
};
