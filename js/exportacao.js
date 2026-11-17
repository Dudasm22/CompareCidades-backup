// ===================== EXPORTAR DADOS IA =====================
// A exportação do histórico de coletas (public.historico) para Excel entra numa
// próxima etapa. O botão "Exportar (.xlsx)" do topo do site continua exportando
// a tabela que está na tela.
function exportarDadosIA() {
    document.getElementById('exportFeedback').classList.add('hidden');
    document.getElementById('exportErroMsg').textContent =
        'A exportação do histórico do banco ainda não está disponível (próxima etapa).';
    document.getElementById('exportErro').classList.remove('hidden');
}
