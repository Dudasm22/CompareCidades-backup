// ===================== FORMATAÇÃO =====================
function formatarReal(valor) {
    const sinal = valor < 0 ? "-" : "";
    return sinal + "R$ " + Math.abs(valor).toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});
}
function paraNumeroGenerico(texto) {
    if (texto == null) return NaN;
    const match = String(texto).match(/-?\d[\d.,]*/);
    if (!match) return NaN;
    let num = match[0];
    if (num.includes(",")) { num = num.replace(/\./g,"").replace(",","."); }
    else if (num.includes(".")) { const p = num.split("."); if (p[p.length-1].length===3) num = p.join(""); }
    const n = parseFloat(num);
    return isNaN(n) ? NaN : n;
}
function formatarNumeroGenerico(num) {
    const s = num >= 0 ? "+" : "";
    return s + num.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});
}
function calcularDiferenca(a, b, fmt=formatarReal) {
    const dif_abs = fmt(b-a);
    let dif_pct = "—";
    if (a !== 0) { const pct=((b-a)/Math.abs(a))*100; dif_pct=(pct>=0?"+":"")+pct.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2})+"%"; }
    return {dif_abs, dif_pct};
}
// Texto vindo do banco (inclusive coletado pela IA) nunca entra cru no HTML
function escaparHtml(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function formatarData(iso) {
    if (!iso) return '—';
    const d = new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso);
    return isNaN(d) ? '—' : d.toLocaleDateString('pt-BR', {timeZone:'America/Sao_Paulo'});
}

// Número de um valor do banco (linha de public.valores). Sem valor publicado = 0.
function numeroDoValor(v) {
    if (!v || v.status !== 'publicado') return 0;
    if (v.valor_num != null && v.valor_num !== '') { const n = Number(v.valor_num); return isNaN(n) ? 0 : n; }
    const n = paraNumeroGenerico(v.valor_exibicao ?? v.valor_texto);
    return isNaN(n) ? 0 : n;
}

// ===================== QUESTIONÁRIO =====================
function obterQuestionario() {
    // número inteiro >= 0 (campo vazio ou negativo vira 0)
    const n = id => Math.max(0, parseInt(document.getElementById(id)?.value||0)||0);
    return {
        adultos:n('q_adultos'), c3:n('q_c3'), c9:n('q_c9'), c14:n('q_c14'),
        c18:n('q_c18'), adol:n('q_adol'), idoso:n('q_idoso'),
        moradia: document.getElementById('q_moradia')?.value||'cApto2',
        carros:n('q_carros'), km_carro:n('q_km_carro'),
        motos:n('q_motos'), km_moto:n('q_km_moto'), transp:n('q_transp'),
        edu_pre:n('q_edu_pre'), edu_fund:n('q_edu_fund'), edu_medio:n('q_edu_medio'), edu_facu:n('q_edu_facu'),
        ps_adulto:n('q_ps_adulto'), ps_c3:n('q_ps_c3'), ps_c9:n('q_ps_c9'),
        ps_c14:n('q_ps_c14'), ps_c18:n('q_ps_c18'), ps_adol:n('q_ps_adol'), ps_idoso:n('q_ps_idoso')
    };
}

// ===================== CÁLCULO DE GASTOS =====================
// valoresCidade: { chave_do_indicador: linha de public.valores }
// p: configuracoes.parametros_calculo (vem do banco)
function calcularGastosEstimados(valoresCidade, q, p) {
    const val = chave => numeroDoValor(valoresCidade?.[chave]);
    // Item sem o preço da cidade = null ("sem dado"), e não R$ 0,00 — só quando o item
    // se aplica à família (sem carro, combustível é 0 mesmo). O total soma o que existe
    // e informa quantos itens faltaram (gastoFaltando).
    const presente = chave => valoresCidade?.[chave]?.status === 'publicado';
    const item = (seAplica, chaves, valor) => (seAplica && chaves.some(c => !presente(c))) ? null : valor;
    const num = x => { const n = Number(x); return isNaN(n) ? 0 : n; };
    const div = (a, b) => b ? a / b : 0;
    const f   = p.fatores_plano_saude || {};

    const totalPessoas  = q.adultos + q.c3 + q.c9 + q.c14 + q.c18 + q.adol + q.idoso;
    const totalAdultos  = q.adultos + q.adol + q.idoso;
    const totalCriancas = q.c3 + q.c9 + q.c14 + q.c18;

    // Moradia — tipo selecionado pelo usuário
    const aluguel = item(true, [q.moradia], val(q.moradia));

    // Água e Energia: conta base da cidade (residência de N pessoas) escalada pelo nº de pessoas
    const fatorEscala = totalPessoas > 0 ? div(totalPessoas, num(p.pessoas_conta_base)) : 1;
    const agua    = item(totalPessoas > 0, ['cAgua'],    val('cAgua')    * fatorEscala);
    const energia = item(totalPessoas > 0, ['cEnergia'], val('cEnergia') * fatorEscala);

    // Internet — fixo por residência
    const internet = item(true, ['cNet'], val('cNet'));

    // Combustível carros: preço da gasolina ÷ rendimento médio do carro
    const comb_carros = item(q.carros * q.km_carro > 0, ['cGas'],
                             q.carros * q.km_carro * div(val('cGas'), num(p.rendimento_carro_km_l)));

    // IPVA (anual ÷ meses) + seguro mensal, por carro
    const ipva_seg = item(q.carros > 0, ['cIpva', 'cSeg'],
                          q.carros * (div(val('cIpva'), num(p.meses_ipva)) + val('cSeg')));

    // Combustível motos: preço do álcool ÷ rendimento médio da moto
    const comb_motos = item(q.motos * q.km_moto > 0, ['cAlc'],
                            q.motos * q.km_moto * div(val('cAlc'), num(p.rendimento_moto_km_l)));

    // Transporte público: passagem × dias úteis × viagens por dia
    const transp_pub = item(q.transp > 0, ['cOniM'],
                            q.transp * val('cOniM') * num(p.dias_uteis_mes) * num(p.viagens_transporte_por_dia));

    // Educação — mensalidades da cidade
    const escola    = item(true, [q.edu_pre > 0 && 'ePre', q.edu_fund > 0 && 'eFund', q.edu_medio > 0 && 'eMedio'].filter(Boolean),
                           q.edu_pre*val('ePre') + q.edu_fund*val('eFund') + q.edu_medio*val('eMedio'));
    const faculdade = item(q.edu_facu > 0, [p.curso_faculdade || 'fAdm'], q.edu_facu * val(p.curso_faculdade || 'fAdm'));

    // Alimentação: cesta básica por pessoa por mês
    const mercado = item(totalPessoas > 0, ['cCesta'], totalPessoas * val('cCesta'));

    // Restaurante: prato feito × adultos × refeições fora por mês
    const restaurante = item(totalAdultos > 0, ['cPf'], totalAdultos * val('cPf') * num(p.refeicoes_fora_por_adulto_mes));

    // Plano de saúde: custo médio da cidade × fatores etários
    const planoBase   = val('cPlano');
    const usaPlano    = q.ps_adulto + q.ps_c3 + q.ps_c9 + q.ps_c14 + q.ps_c18 + q.ps_adol + q.ps_idoso > 0;
    const plano_saude = item(usaPlano, ['cPlano'], planoBase * ( q.ps_adulto * num(f.adulto)
                                    + q.ps_c3     * num(f.c3)
                                    + q.ps_c9     * num(f.c9)
                                    + q.ps_c14    * num(f.c14)
                                    + q.ps_c18    * num(f.c18)
                                    + q.ps_adol   * num(f.adol)
                                    + q.ps_idoso  * num(f.idoso) ));

    // Lazer: estimativa por pessoa (parâmetro, sem dado da cidade)
    const lazer = totalAdultos * num(p.lazer_por_adulto) + totalCriancas * num(p.lazer_por_crianca);

    const itens = [aluguel, agua, energia, internet,
                   comb_carros, ipva_seg, comb_motos, transp_pub,
                   escola, faculdade, mercado, restaurante,
                   plano_saude, lazer];
    const gastoTotal    = itens.reduce((s, x) => s + (x ?? 0), 0);
    const gastoFaltando = itens.filter(x => x === null).length;

    return {aluguel, agua, energia, internet,
            comb_carros, ipva_seg, comb_motos, transp_pub,
            escola, faculdade, mercado, restaurante,
            plano_saude, lazer, gastoTotal, gastoFaltando};
}
