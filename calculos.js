// ===================== FUNÇÕES DE CÁLCULO =====================
function formatarReal(valor) {
    const sinal = valor < 0 ? "-" : "";
    return sinal + "R$ " + Math.abs(valor).toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});
}
function paraNumero(v) {
    if (typeof v === "number") return v;
    return parseFloat(String(v).replace(/\./g,"").replace(",","."));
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
const UNIDADES_SEM_DIFF = new Set(["Texto","Texto e %","Grau","CEP"]);
const ITENS_SEM_DIFF = new Set(["Código IBGE","DDD"]);

// ===================== QUESTIONÁRIO =====================
function obterQuestionario() {
    const n = id => parseInt(document.getElementById(id)?.value||0)||0;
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

// ===================== CÁLCULO DE GASTOS — 100% baseado nos dados da cidade =====================
function calcularGastosEstimados(cidadeKey, q) {
    const c = baseCidades[cidadeKey];
    const totalPessoas = q.adultos + q.c3 + q.c9 + q.c14 + q.c18 + q.adol + q.idoso;
    const totalAdultos = q.adultos + q.adol + q.idoso;
    const totalCriancas = q.c3 + q.c9 + q.c14 + q.c18;

    // Moradia — tipo selecionado pelo usuário
    const aluguel = paraNumero(c[q.moradia] ?? c.cApto2);

    // Água e Energia: conta base da cidade escalada pelo nº de pessoas
    // (referência: conta média para residência de 4 pessoas)
    const aguaBase    = paraNumero(c.cAgua);
    const energiaBase = paraNumero(c.cEnergia);
    const fatorEscala = totalPessoas > 0 ? totalPessoas / 4 : 1;
    const agua    = aguaBase    * fatorEscala;
    const energia = energiaBase * fatorEscala;

    // Internet — fixo por residência
    const internet = paraNumero(c.cNet);

    // Combustível carros: preço da gasolina ÷ rendimento médio carro (10 km/l)
    const comb_carros = q.carros * q.km_carro * (paraNumero(c.cGas) / 10);

    // IPVA: valor anual cadastrado ÷ 12 meses + seguro mensal por carro
    const ipva_seg = q.carros * ((paraNumero(c.cIpva) / 12) + paraNumero(c.cSeg));

    // Combustível motos: preço do álcool ÷ rendimento médio moto (25 km/l)
    const comb_motos = q.motos * q.km_moto * (paraNumero(c.cAlc) / 25);

    // Transporte público: passagem × 22 dias úteis × ida + volta
    const transp_pub = q.transp * paraNumero(c.cOniM) * 22 * 2;

    // Educação — mensalidades diretas da cidade
    const escola    = q.edu_pre*paraNumero(c.ePre) + q.edu_fund*paraNumero(c.eFund) + q.edu_medio*paraNumero(c.eMedio);
    const faculdade = q.edu_facu * paraNumero(c.fAdm);

    // Alimentação: cesta básica da cidade por pessoa por mês
    const mercado = totalPessoas * paraNumero(c.cCesta);

    // Restaurante: prato feito da cidade × adultos × ~12 refeições/mês fora de casa
    const restaurante = totalAdultos * paraNumero(c.cPf) * 12;

    // Plano de saúde: custo médio da cidade × fatores etários ANS
    // (Fator 1.0 = adulto base; bebê ~0,40; criança ~0,50; pré-adol ~0,60; adol ~0,70; jovem adulto ~0,80; idoso ~1,95)
    const planoBase   = paraNumero(c.cPlano);
    const plano_saude = q.ps_adulto * planoBase * 1.00
                      + q.ps_c3    * planoBase * 0.40
                      + q.ps_c9    * planoBase * 0.50
                      + q.ps_c14   * planoBase * 0.60
                      + q.ps_c18   * planoBase * 0.70
                      + q.ps_adol  * planoBase * 0.80
                      + q.ps_idoso * planoBase * 1.95;

    // Lazer: estimativa fixa (sem dado direto nas informações da cidade)
    // Adultos: R$150/mês | Crianças: R$80/mês
    const lazer = totalAdultos * 150 + totalCriancas * 80;

    const gastoTotal = aluguel + agua + energia + internet
                     + comb_carros + ipva_seg + comb_motos + transp_pub
                     + escola + faculdade + mercado + restaurante
                     + plano_saude + lazer;

    return {aluguel, agua, energia, internet,
            comb_carros, ipva_seg, comb_motos, transp_pub,
            escola, faculdade, mercado, restaurante,
            plano_saude, lazer, gastoTotal};
}
function calcularDiferenca(a, b, fmt=formatarReal) {
    const dif_abs = fmt(b-a);
    let dif_pct = "—";
    if (a !== 0) { const pct=((b-a)/Math.abs(a))*100; dif_pct=(pct>=0?"+":"")+pct.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2})+"%"; }
    return {dif_abs, dif_pct};
}
