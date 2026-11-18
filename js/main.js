// ===================== INIT =====================
window.onload = async function() {
    renderizarBanners();
    inicializarTabelaMestre();               // "Carregando dados…"

    if (!sb) {
        estado.erro = CC_ERRO_CONFIG;
        inicializarTabelaMestre();
        return;
    }

    registrarAcesso();
    try {
        await carregarCatalogo();
        popularUFs();
    } catch (e) {
        console.error('CompareCidades: falha ao carregar o catálogo', e);
        estado.erro = 'Não foi possível carregar os dados do banco. Tente recarregar a página.';
    }
    inicializarTabelaMestre();               // "Escolha uma cidade…"
};
