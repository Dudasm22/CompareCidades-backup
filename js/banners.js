// ===================== BANNERS =====================
// Tabela public.banners (uma linha por espaço) + configuracoes.adsense (ID de editor).
// Em cada espaço vale, nesta ordem:
//   1. anúncio direto (imagem + link) ativo e dentro do período;
//   2. Google AdSense, se o espaço tem adsense_slot e o site tem o ID de editor;
//   3. anúncio de demonstração (enquanto nada foi configurado no espaço).
const POSICOES_BANNER = ['topo', 'esq', 'dir', 'rod'];
const NOMES_BANNER = { topo: 'Topo', esq: 'Esquerdo', dir: 'Direito', rod: 'Rodapé' };
const RE_ADSENSE_CLIENTE = /^ca-pub-\d{10,20}$/;
const RE_ADSENSE_SLOT = /^\d{6,20}$/;
const RE_URL = /^https?:\/\/\S+$/i;

async function lerBannersDoBanco() {
    if (!sb) return { linhas: {}, cliente: null };
    const [b, c] = await Promise.all([
        sb.from('banners').select('posicao,imagem_url,link,alt,ativo,inicio,fim,adsense_slot,exibir'),
        sb.from('configuracoes').select('valor').eq('chave', 'adsense').maybeSingle()
    ]);
    const linhas = {};
    (b.data || []).forEach(r => { linhas[r.posicao] = r; });
    const cliente = c.data?.valor?.cliente;
    return { linhas, cliente: RE_ADSENSE_CLIENTE.test(cliente || '') ? cliente : null };
}

// Tamanho exato de cada espaço (largura × altura, em px)
const TAMANHO_BANNER = { topo: [728, 90], esq: [160, 600], dir: [160, 600], rod: [728, 90] };
const BUCKET_BANNERS = 'banners';
const arquivoBanner = {};   // pos → { img, nome, tipo }   imagem escolhida no computador
const imagemGerada  = {};   // pos → { blob, tipo, ext, previa }   já no tamanho do espaço, falta enviar
const urlSalva      = {};   // pos → imagem_url gravada no banco (para apagar a antiga ao trocar)

// ── Card de confirmação (só no painel admin) ──
// Aparece no canto da tela, por cima do painel, e some sozinho quando deu certo.
function mostrarCardBanner({ titulo, texto, ok, imagem }) {
    const card = document.getElementById('cardBannerSalvo');
    if (!card) return;
    card.innerHTML = `
        <div class="bg-white rounded-2xl shadow-2xl border border-slate-200 border-l-4 ${ok ? 'border-l-emerald-500' : 'border-l-red-500'} p-4 flex gap-3 text-left">
            <div class="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-lg ${ok ? 'bg-emerald-100 text-emerald-600' : 'bg-red-100 text-red-600'}">
                <i class="fa-solid ${ok ? 'fa-circle-check' : 'fa-circle-exclamation'}"></i>
            </div>
            <div class="flex-1 min-w-0">
                <p class="font-black text-sm text-slate-900">${escaparHtml(titulo)}</p>
                <p class="text-xs text-slate-500 mt-0.5 leading-relaxed">${escaparHtml(texto)}</p>
                ${imagem ? `<img src="${escaparHtml(imagem)}" alt="" class="mt-2 rounded-lg border border-slate-200 max-h-24 max-w-full object-contain">` : ''}
            </div>
            <button type="button" onclick="fecharCardBanner()" title="Fechar" class="text-slate-400 hover:text-slate-700 self-start cursor-pointer"><i class="fa-solid fa-xmark"></i></button>
        </div>`;
    card.classList.remove('hidden');
    clearTimeout(mostrarCardBanner._t);
    if (ok) mostrarCardBanner._t = setTimeout(fecharCardBanner, 6000);
}

function fecharCardBanner() {
    document.getElementById('cardBannerSalvo')?.classList.add('hidden');
}

// Mensagem dentro do cartão do banner (embaixo do botão Salvar)
function avisoCartaoBanner(pos, texto, ok) {
    const el = document.getElementById(`b_${pos}_status`);
    if (!el) return;
    el.className = 'text-xs font-bold rounded-lg px-3 py-2 flex items-center gap-2 border ' +
        (ok ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-600');
    el.innerHTML = `<i class="fa-solid ${ok ? 'fa-circle-check' : 'fa-circle-exclamation'}"></i> ${escaparHtml(texto)}`;
}

// Mensagens que não são de um banner só (ID do AdSense, erro ao carregar)
function mensagemBanner(texto, ok) {
    mostrarCardBanner({ titulo: ok ? 'Salvo!' : 'Não foi possível salvar', texto, ok });
}

// ── Imagem: escolher no computador, ajustar ao tamanho exato, prévia ──
function carregarImagemDeArquivo(arquivo) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(arquivo);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('imagem inválida')); };
        img.src = url;
    });
}

function canvasParaBlob(canvas, tipo, qualidade) {
    return new Promise(resolve => canvas.toBlob(resolve, tipo, qualidade));
}

// Desenha a imagem exatamente na proporção do espaço (w × h).
//   cobrir:   preenche tudo e corta o que sobra (centralizado);
//   encaixar: mostra a imagem inteira e pinta a sobra com a cor de fundo.
// Gera em 2× (ex.: 1456 × 180) quando a original tem resolução para isso, para
// ficar nítida em telas de alta densidade — no site ela aparece com w × h px.
// Devolve também quanto da imagem original foi cortado (0 a 1).
function desenharBannerAjustado(img, w, h, modo, fundo) {
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const precisa2x = modo === 'cobrir' ? Math.max(2 * w / iw, 2 * h / ih) : Math.min(2 * w / iw, 2 * h / ih);
    const k = precisa2x <= 1 ? 2 : 1;
    const W = w * k, H = h * k;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = fundo || '#ffffff';
    ctx.fillRect(0, 0, W, H);
    const s = modo === 'cobrir' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
    const dw = iw * s, dh = ih * s;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    const cortado = modo === 'cobrir' ? Math.max(0, 1 - (W * H) / (dw * dh)) : 0;
    return { canvas, escala: k, cortado };
}

async function escolherArquivoBanner(pos, input) {
    const arquivo = input.files && input.files[0];
    input.value = '';               // permite escolher o mesmo arquivo de novo
    if (!arquivo) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(arquivo.type))
        return avisoCartaoBanner(pos, 'Formato não aceito: use JPG, PNG, WebP ou GIF.', false);
    if (arquivo.size > 20 * 1024 * 1024)
        return avisoCartaoBanner(pos, 'Arquivo muito grande (máx. 20 MB).', false);
    try {
        arquivoBanner[pos] = { img: await carregarImagemDeArquivo(arquivo), nome: arquivo.name, tipo: arquivo.type };
    } catch (e) {
        return avisoCartaoBanner(pos, 'Não foi possível abrir essa imagem.', false);
    }
    document.getElementById(`b_${pos}_ativo`).checked = true;   // escolheu imagem = quer o anúncio no ar
    await reajustarArquivoBanner(pos);
}

// Gera (de novo) a imagem ajustada com o modo e a cor escolhidos no cartão
async function reajustarArquivoBanner(pos) {
    const modo = document.getElementById(`b_${pos}_ajuste`).value;
    document.getElementById(`b_${pos}_fundo`).classList.toggle('hidden', modo !== 'encaixar');
    const fonte = arquivoBanner[pos];
    if (!fonte) return;
    const [w, h] = TAMANHO_BANNER[pos];
    const { canvas, escala, cortado } = desenharBannerAjustado(fonte.img, w, h, modo, document.getElementById(`b_${pos}_fundo`).value);

    // PNG/GIF podem ter transparência e texto fino: saem em PNG; fotos saem em JPG.
    let tipo = /png|gif/.test(fonte.tipo) ? 'image/png' : 'image/jpeg';
    let blob = await canvasParaBlob(canvas, tipo, 0.9);
    if (blob && blob.size > 1.8 * 1024 * 1024) { tipo = 'image/jpeg'; blob = await canvasParaBlob(canvas, tipo, 0.88); }
    if (!blob) return avisoCartaoBanner(pos, 'Não foi possível ajustar a imagem neste navegador.', false);

    if (imagemGerada[pos]?.previa) URL.revokeObjectURL(imagemGerada[pos].previa);
    imagemGerada[pos] = { blob, tipo, ext: tipo === 'image/png' ? 'png' : 'jpg', previa: URL.createObjectURL(blob) };

    const iw = fonte.img.naturalWidth, ih = fonte.img.naturalHeight;
    const linhas = [`Original: ${iw} × ${ih} px → ajustada para ${w} × ${h} px` + (escala > 1 ? ` (salva em ${w * escala} × ${h * escala} px para telas de alta resolução)` : '') + '.'];
    if (cortado > 0.01) linhas.push(`Foram cortados ${Math.round(cortado * 100)}% das bordas para preencher o espaço. Se cortou algo importante, use "Encaixar sem cortar".`);
    if (escala === 1 && (iw < w || ih < h)) linhas.push('A imagem original é menor que o espaço e foi ampliada: pode ficar um pouco borrada.');
    if (/gif/.test(fonte.tipo)) linhas.push('GIF animado vira imagem parada.');
    renderizarPreviaBanner(pos, imagemGerada[pos].previa, linhas, 'Prévia — será enviada ao clicar em Salvar');
    previaNoSite(pos);
    document.getElementById(`b_${pos}_img`).placeholder = 'preenchida ao salvar (imagem enviada)';
    document.getElementById(`b_${pos}_status`).classList.add('hidden');
}

function renderizarPreviaBanner(pos, src, linhas, titulo) {
    const box = document.getElementById(`b_${pos}_previa`);
    const [w, h] = TAMANHO_BANNER[pos];
    const vertical = h > w;
    box.innerHTML = `
        <p class="text-[10px] font-bold text-slate-500 mb-1">${escaparHtml(titulo)}</p>
        <div class="relative rounded-lg border border-slate-200 p-2 flex justify-center" style="background:repeating-conic-gradient(#f1f5f9 0% 25%,#ffffff 0% 50%) 50%/16px 16px">
            <img src="${escaparHtml(src)}" alt="Prévia do banner" style="${vertical ? 'height:240px;width:auto' : 'width:100%;max-width:' + w + 'px;height:auto'};aspect-ratio:${w}/${h};object-fit:contain;display:block">
            <button type="button" onclick="removerImagemBanner('${pos}')" title="Tirar esta imagem" aria-label="Tirar esta imagem"
                    class="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-white/95 border border-slate-300 shadow text-slate-500 hover:bg-red-50 hover:text-red-600 hover:border-red-300 flex items-center justify-center cursor-pointer transition">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        ${linhas.map(l => `<p class="text-[10px] text-slate-500 mt-1">${escaparHtml(l)}</p>`).join('')}`;
    box.classList.remove('hidden');
}

// X da prévia: tira a imagem do cartão.
//   - imagem escolhida e ainda não salva: descarta e volta a mostrar a imagem salva (se houver);
//   - imagem já salva: limpa a URL e desliga o anúncio direto; sai do site ao clicar em Salvar
//     (e o arquivo enviado pelo painel é apagado do Storage nessa hora).
function removerImagemBanner(pos) {
    const campo = document.getElementById(`b_${pos}_img`);
    if (imagemGerada[pos]) {
        URL.revokeObjectURL(imagemGerada[pos].previa);
        delete imagemGerada[pos]; delete arquivoBanner[pos];
        campo.placeholder = 'https://...';
        // escolher o arquivo tinha marcado "ativo"; sem nenhuma imagem, desmarca
        if (!campo.value.trim()) document.getElementById(`b_${pos}_ativo`).checked = false;
        document.getElementById(`b_${pos}_status`).classList.add('hidden');
        previaDaUrl(pos);
        return;
    }
    campo.value = '';
    document.getElementById(`b_${pos}_ativo`).checked = false;
    previaDaUrl(pos);
    if (urlSalva[pos]) avisoCartaoBanner(pos, 'Imagem retirada. Clique em Salvar para tirar do site.', true);
}

// ── Prévia "Como vai ficar no site" ──
// Miniatura da página (desenhada numa tela de 1280 px e reduzida para caber no cartão)
// com os 4 espaços nas posições e tamanhos reais. O espaço deste cartão mostra o que vai
// aparecer de fato: anúncio direto (se ativo e com imagem), senão AdSense, senão demonstração.
// Só um recorte da página: topo e rodapé mostram a faixa deles; laterais, a área do meio.
const PAGINA_PREVIA = {
    largura: 1280,
    espacos: {   // x, y, largura, altura (px numa tela de 1280)
        topo: [276, 124, 728, 90], esq: [16, 238, 160, 600], dir: [1104, 238, 160, 600], rod: [276, 862, 728, 90]
    },
    recorte: { topo: [0, 330], rod: [640, 980], esq: [0, 980], dir: [0, 980] }   // y inicial, y final
};
const observadorPrevia = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(entradas => entradas.forEach(e => ajustarEscalaPrevia(e.target)))
    : null;

function ajustarEscalaPrevia(caixa) {
    const pagina = caixa.firstElementChild;
    if (!pagina || !caixa.clientWidth) return;
    const escala = caixa.clientWidth / PAGINA_PREVIA.largura;
    pagina.style.transform = `scale(${escala})`;
    caixa.style.height = (Number(caixa.dataset.altura) * escala) + 'px';
}

// O que este espaço vai mostrar no site, com os valores que estão no cartão agora
function conteudoPrevistoBanner(pos) {
    if (!document.getElementById(`b_${pos}_exibir`).checked)
        return { tipo: 'desabilitado', texto: 'espaço desabilitado — não aparece no site' };
    const url = document.getElementById(`b_${pos}_img`).value.trim();
    const ativo = document.getElementById(`b_${pos}_ativo`).checked;
    const slot = document.getElementById(`b_${pos}_adslot`).value.replace(/\s/g, '');
    const cliente = (document.getElementById('adsenseCliente')?.value || '').trim();
    const imagem = imagemGerada[pos]?.previa || (RE_URL.test(url) ? url : null);
    if (ativo && imagem) return { tipo: 'direto', imagem, texto: 'Anúncio direto' + (imagemGerada[pos] ? ' (imagem ainda não salva)' : '') };
    const motivo = imagem ? 'anúncio direto desligado' : 'sem imagem';
    if (RE_ADSENSE_CLIENTE.test(cliente) && RE_ADSENSE_SLOT.test(slot)) return { tipo: 'adsense', texto: `Google AdSense (${motivo})` };
    return { tipo: 'demo', texto: `Anúncio de demonstração (${motivo})` };
}

function previaNoSite(pos) {
    const cartao = document.getElementById(`b_${pos}_salvar`);
    if (!cartao) return;
    let bloco = document.getElementById(`b_${pos}_site`);
    if (!bloco) {
        bloco = document.createElement('div');
        bloco.id = `b_${pos}_site`;
        cartao.parentNode.insertBefore(bloco, cartao);
    }
    const [w, h] = TAMANHO_BANNER[pos];
    const [y0, y1] = PAGINA_PREVIA.recorte[pos];
    const previsto = conteudoPrevistoBanner(pos);
    const caixa = (p, [x, y, cw, ch]) => `position:absolute;left:${x}px;top:${y - y0}px;width:${cw}px;height:${ch}px`;

    const espacos = Object.entries(PAGINA_PREVIA.espacos).map(([p, r]) => {
        if (p !== pos) {
            // outros espaços: desabilitados não aparecem na miniatura
            if (document.getElementById(`b_${p}_exibir`) && !document.getElementById(`b_${p}_exibir`).checked) return '';
            return `<div style="${caixa(p, r)};border:3px dashed #cbd5e1;border-radius:12px;background:#f1f5f9;display:flex;align-items:center;justify-content:center;color:#94a3b8;font:700 22px sans-serif">${escaparHtml(NOMES_BANNER[p])}</div>`;
        }
        let dentro;
        if (previsto.tipo === 'desabilitado') {
            return `<div style="${caixa(p, r)};border:4px dashed #f87171;border-radius:12px;background:repeating-linear-gradient(45deg,#fef2f2,#fef2f2 14px,#fee2e2 14px,#fee2e2 28px);display:flex;flex-direction:column;align-items:center;justify-content:center;color:#dc2626;font:800 24px sans-serif;text-align:center"><span>DESABILITADO</span><span style="font-weight:400;font-size:20px">não aparece no site</span></div>`;
        } else if (previsto.tipo === 'direto') {
            dentro = `<img src="${escaparHtml(previsto.imagem)}" alt="" style="display:block;margin:0 auto;width:100%;max-width:${w}px;height:auto;max-height:${h}px;aspect-ratio:${w}/${h};object-fit:contain;border-radius:12px">`;
        } else if (previsto.tipo === 'adsense') {
            dentro = `<div style="width:100%;height:100%;border-radius:12px;background:#fff;border:2px solid #e2e8f0;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#64748b;font:700 22px sans-serif;text-align:center"><span style="font-size:30px">Google AdSense</span><span style="font-weight:400">anúncio escolhido pelo Google</span></div>`;
        } else {
            // ids próprios na cópia da prévia: com o mesmo id do site, o degradê do anúncio
            // de demonstração no site passaria a apontar para esta cópia (escondida) e sumiria
            const demo = (DEMO_BANNERS[pos] || '')
                .replace(/id="(\w+)"/g, (t, id) => `id="${id}_previa"`)
                .replace(/url\(#(\w+)\)/g, (t, id) => `url(#${id}_previa)`);
            dentro = `<div style="width:100%;height:100%;border-radius:12px;overflow:hidden">${demo}</div>`;
        }
        return `<div style="${caixa(p, r)};outline:6px solid #00B5AF;outline-offset:6px;border-radius:12px">${dentro}</div>`;
    }).join('');

    const altura = y1 - y0;
    bloco.innerHTML = `
        <p class="text-slate-500 font-bold mb-1 flex items-center gap-1.5"><i class="fa-solid fa-eye text-teal-500"></i> Como vai ficar no site</p>
        <div class="previa-site rounded-lg border border-slate-200 overflow-hidden relative bg-slate-50" data-altura="${altura}">
            <div style="position:absolute;left:0;top:0;width:${PAGINA_PREVIA.largura}px;height:${altura}px;transform-origin:0 0">
                <div style="position:absolute;left:0;top:${-y0}px;width:1280px;height:80px;background:linear-gradient(90deg,#fff 0,#fff 312px,#1B3068 376px,#1B3068 100%)">
                    <img src="assets/logo.png" alt="" style="position:absolute;left:16px;top:12px;height:56px">
                    <div style="position:absolute;left:470px;top:16px;width:520px;height:48px;border-radius:12px;background:rgba(255,255,255,.1)"></div>
                    <div style="position:absolute;right:16px;top:20px;width:150px;height:40px;border-radius:10px;background:#00B5AF"></div>
                </div>
                <div style="position:absolute;left:192px;top:${238 - y0}px;width:896px;height:600px;border-radius:16px;background:#fff;border:2px solid #e2e8f0;padding:28px">
                    ${Array.from({ length: 12 }, (_, i) => `<div style="height:16px;margin:0 0 30px;border-radius:8px;background:#e2e8f0;width:${[90, 70, 80, 60][i % 4]}%"></div>`).join('')}
                </div>
                ${espacos}
            </div>
        </div>
        <p class="text-[10px] text-slate-400 mt-1">Neste espaço: <b class="text-slate-600">${escaparHtml(previsto.texto)}</b>. Página reduzida (tela de 1280 px); no site o banner tem ${w} × ${h} px.</p>`;
    const area = bloco.querySelector('.previa-site');
    ajustarEscalaPrevia(area);
    if (observadorPrevia) observadorPrevia.observe(area);
}

// ── Habilitar / desabilitar o espaço (chave no título do cartão) ──
// Vale na hora (grava só banners.exibir): desabilitado, o espaço some do site; o resto
// das configurações do cartão fica guardado.
function visualExibirBanner(pos) {
    const ligado = document.getElementById(`b_${pos}_exibir`).checked;
    const txt = document.getElementById(`b_${pos}_exibir_txt`);
    txt.textContent = ligado ? 'Habilitado' : 'Desabilitado';
    txt.className = 'text-[11px] ' + (ligado ? 'text-emerald-600' : 'text-red-600');
    // campos do cartão ficam apagados (continuam editáveis)
    document.getElementById(`b_${pos}_salvar`).parentNode.classList.toggle('opacity-50', !ligado);
}

async function alternarExibirBanner(pos) {
    const chave = document.getElementById(`b_${pos}_exibir`);
    const exibir = chave.checked;
    const nome = 'Banner ' + NOMES_BANNER[pos];
    visualExibirBanner(pos);
    previaNoSite(pos);
    POSICOES_BANNER.filter(p => p !== pos).forEach(previaNoSite);
    chave.disabled = true;
    try {
        const { data, error } = await sb.from('banners').upsert({ posicao: pos, exibir }, { onConflict: 'posicao' }).select('posicao');
        if (error) throw new Error(error.message);
        if (!data || !data.length) throw new Error('sem permissão de administrador');
        const texto = exibir ? 'O espaço voltou a aparecer no site.' : 'O espaço não aparece mais no site. As configurações ficam guardadas para quando habilitar de novo.';
        avisoCartaoBanner(pos, texto, true);
        mostrarCardBanner({ titulo: `${nome} ${exibir ? 'habilitado' : 'desabilitado'}`, texto, ok: true });
        renderizarBanners();
    } catch (e) {
        chave.checked = !exibir;   // volta como estava
        visualExibirBanner(pos);
        POSICOES_BANNER.forEach(previaNoSite);
        avisoCartaoBanner(pos, 'Não foi possível alterar: ' + e.message, false);
        mostrarCardBanner({ titulo: `${nome} não foi alterado`, texto: e.message, ok: false });
    } finally {
        chave.disabled = false;
    }
}

// Ligar/desligar o anúncio, mudar o AdSense: atualiza a prévia na hora
document.addEventListener('input', aoMudarCampoBanner);
document.addEventListener('change', aoMudarCampoBanner);
function aoMudarCampoBanner(ev) {
    const id = ev.target && ev.target.id;
    if (!id) return;
    const m = id.match(/^b_(topo|esq|dir|rod)_(ativo|adslot)$/);
    if (m) previaNoSite(m[1]);
    else if (id === 'adsenseCliente') POSICOES_BANNER.forEach(previaNoSite);
}

// Imagem por URL: só mostra a prévia e avisa se a proporção não bate
function mostrarPreviaUrlBanner(pos) {
    // digitou uma URL: ela passa a valer no lugar da imagem escolhida no computador
    if (imagemGerada[pos]) {
        URL.revokeObjectURL(imagemGerada[pos].previa);
        delete imagemGerada[pos]; delete arquivoBanner[pos];
        document.getElementById(`b_${pos}_img`).placeholder = 'https://...';
    }
    clearTimeout(timerPreviaUrl[pos]);
    timerPreviaUrl[pos] = setTimeout(() => previaDaUrl(pos), 400);
}
const timerPreviaUrl = {};

function previaDaUrl(pos) {
    previaNoSite(pos);
    const url = document.getElementById(`b_${pos}_img`).value.trim();
    const box = document.getElementById(`b_${pos}_previa`);
    if (!RE_URL.test(url)) { box.classList.add('hidden'); return; }
    const [w, h] = TAMANHO_BANNER[pos];
    const img = new Image();
    img.onload = () => {
        if (document.getElementById(`b_${pos}_img`).value.trim() !== url) return;
        const iw = img.naturalWidth, ih = img.naturalHeight;
        const linhas = [`Imagem: ${iw} × ${ih} px · espaço: ${w} × ${h} px.`];
        if (Math.abs(iw / ih - w / h) / (w / h) > 0.03)
            linhas.push('A proporção é diferente do espaço: no site ela aparece inteira, com sobra nas bordas. Para ajustar ao tamanho exato, baixe a imagem e use "Enviar imagem".');
        renderizarPreviaBanner(pos, url, linhas, 'Prévia da imagem da URL');
    };
    img.onerror = () => {
        if (document.getElementById(`b_${pos}_img`).value.trim() !== url) return;
        box.innerHTML = '<p class="text-[10px] font-bold text-red-600">Não foi possível abrir a imagem desta URL.</p>';
        box.classList.remove('hidden');
    };
    img.src = url;
}

// Envia a imagem ajustada para o Storage (bucket público "banners") e devolve a URL pública
async function enviarImagemBanner(pos) {
    const g = imagemGerada[pos];
    const carimbo = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const caminho = `${pos}/${carimbo}-${Math.random().toString(36).slice(2, 8)}.${g.ext}`;
    const { error } = await sb.storage.from(BUCKET_BANNERS).upload(caminho, g.blob, {
        contentType: g.tipo, cacheControl: '31536000', upsert: false
    });
    if (error) throw new Error('envio da imagem falhou: ' + error.message);
    return sb.storage.from(BUCKET_BANNERS).getPublicUrl(caminho).data.publicUrl;
}

// Caminho dentro do bucket, se a URL for de uma imagem enviada pelo painel
function caminhoNoBucket(url) {
    const marca = `/storage/v1/object/public/${BUCKET_BANNERS}/`;
    const i = (url || '').indexOf(marca);
    return i >= 0 ? decodeURIComponent(url.slice(i + marca.length).split('?')[0]) : null;
}

// Painel: preenche os campos com o que está no banco
async function carregarBannersAdmin() {
    try {
        const { linhas, cliente } = await lerBannersDoBanco();
        const campoCliente = document.getElementById('adsenseCliente');
        if (campoCliente) campoCliente.value = cliente || '';
        for (const pos of POSICOES_BANNER) {
            urlSalva[pos] = linhas[pos]?.imagem_url || null;
            if (imagemGerada[pos]) URL.revokeObjectURL(imagemGerada[pos].previa);
            delete imagemGerada[pos]; delete arquivoBanner[pos];
            document.getElementById(`b_${pos}_status`)?.classList.add('hidden');
            let r = linhas[pos] || {};
            // banner salvo pela versão antiga (só neste navegador): traz para o formulário
            if (!r.imagem_url) {
                try {
                    const antigo = JSON.parse(localStorage.getItem(`banner_${pos}`) || 'null');
                    if (antigo && antigo.img) r = { ...r, imagem_url: antigo.img, link: antigo.link, alt: antigo.alt, ativo: antigo.ativo };
                } catch (e) {}
            }
            document.getElementById(`b_${pos}_img`).value = r.imagem_url || '';
            document.getElementById(`b_${pos}_link`).value = r.link || '';
            document.getElementById(`b_${pos}_alt`).value = r.alt || '';
            document.getElementById(`b_${pos}_ativo`).checked = !!r.ativo;
            document.getElementById(`b_${pos}_adslot`).value = r.adsense_slot || '';
            document.getElementById(`b_${pos}_exibir`).checked = r.exibir !== false;
            visualExibirBanner(pos);
            document.getElementById(`b_${pos}_img`).placeholder = 'https://...';
            previaDaUrl(pos);
        }
        POSICOES_BANNER.forEach(previaNoSite);   // miniaturas já sabendo quais espaços estão desabilitados
    } catch (e) {
        mensagemBanner('Não foi possível carregar os banners do banco.', false);
    }
}

async function salvarBanner(pos) {
    const campoImg = document.getElementById(`b_${pos}_img`);
    let img = campoImg.value.trim();
    const link = document.getElementById(`b_${pos}_link`).value.trim();
    const alt = document.getElementById(`b_${pos}_alt`).value.trim();
    const ativo = document.getElementById(`b_${pos}_ativo`).checked;
    const slot = document.getElementById(`b_${pos}_adslot`).value.replace(/\s/g, '');
    const nome = 'Banner ' + NOMES_BANNER[pos];
    const pendente = !!imagemGerada[pos];
    const erro = texto => {
        avisoCartaoBanner(pos, texto, false);
        mostrarCardBanner({ titulo: `${nome} não foi salvo`, texto, ok: false });
    };

    if (!pendente && img && !RE_URL.test(img)) return erro('A URL da imagem precisa começar com https://');
    if (link && !RE_URL.test(link)) return erro('O link de destino precisa começar com https://');
    if (ativo && !img && !pendente) return erro('Para ativar o anúncio direto, envie uma imagem ou informe a URL dela.');
    if (slot && !RE_ADSENSE_SLOT.test(slot)) return erro('O ID do bloco do AdSense tem só números (ex.: 1234567890).');

    const botao = document.getElementById(`b_${pos}_salvar`);
    const textoBotao = botao ? botao.innerHTML : '';
    if (botao) { botao.disabled = true; botao.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> ${pendente ? 'Enviando imagem…' : 'Salvando…'}`; }
    let enviada = null;
    try {
        if (pendente) {
            enviada = await enviarImagemBanner(pos);
            img = enviada;
        }
        const { data, error } = await sb.from('banners').upsert({
            posicao: pos, imagem_url: img || null, link: link || null, alt: alt || null,
            ativo, adsense_slot: slot || null
        }, { onConflict: 'posicao' }).select('posicao');
        if (error) throw new Error(error.message);
        if (!data || !data.length) throw new Error('sem permissão de administrador');
        try { localStorage.removeItem(`banner_${pos}`); } catch (e) {}

        // a imagem anterior, se foi enviada pelo painel e não é mais usada, sai do Storage
        const antiga = caminhoNoBucket(urlSalva[pos]);
        if (antiga && urlSalva[pos] !== img) sb.storage.from(BUCKET_BANNERS).remove([antiga]).catch(() => {});
        urlSalva[pos] = img || null;
        if (pendente) {
            URL.revokeObjectURL(imagemGerada[pos].previa);
            delete imagemGerada[pos]; delete arquivoBanner[pos];
            campoImg.value = img;
            campoImg.placeholder = 'https://...';
            previaDaUrl(pos);
        }

        const { cliente } = await lerBannersDoBanco().catch(() => ({ cliente: null }));
        const noAr = ativo && img ? 'O anúncio direto já aparece para todos os visitantes do site.'
            : (cliente && slot) ? 'Anúncio direto desligado: neste espaço aparece o Google AdSense.'
            : 'Anúncio direto desligado: neste espaço aparece o anúncio de demonstração.';
        avisoCartaoBanner(pos, `Salvo às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}. ${noAr}`, true);
        mostrarCardBanner({ titulo: `${nome} salvo!`, texto: noAr, ok: true, imagem: ativo && img ? img : null });
        previaNoSite(pos);
        renderizarBanners();
    } catch (e) {
        // imagem subiu mas o banner não foi gravado: não deixa arquivo solto no Storage
        if (enviada) sb.storage.from(BUCKET_BANNERS).remove([caminhoNoBucket(enviada)]).catch(() => {});
        erro(e.message);
    } finally {
        if (botao) { botao.disabled = false; botao.innerHTML = textoBotao; }
    }
}

async function salvarAdsenseCliente() {
    const cliente = document.getElementById('adsenseCliente').value.trim();
    if (cliente && !RE_ADSENSE_CLIENTE.test(cliente))
        return mensagemBanner('ID de editor inválido: use o formato ca-pub-0000000000000000 (está no AdSense em Conta → Informações da conta).', false);
    try {
        const { data, error } = await sb.from('configuracoes').upsert({
            chave: 'adsense', valor: { cliente: cliente || null },
            descricao: 'Google AdSense: "cliente" = ID de editor (ca-pub-0000000000000000). Vazio = AdSense desligado no site.'
        }, { onConflict: 'chave' }).select('chave');
        if (error) throw new Error(error.message);
        if (!data || !data.length) throw new Error('sem permissão de administrador');
        mensagemBanner(cliente ? 'ID do AdSense salvo.' : 'AdSense desligado no site.', true);
        renderizarBanners();
    } catch (e) {
        mensagemBanner('ID do AdSense não foi salvo: ' + e.message, false);
    }
}

function carregarScriptAdsense(cliente) {
    if (document.getElementById('scriptAdsense')) return;
    const s = document.createElement('script');
    s.id = 'scriptAdsense';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(cliente);
    document.head.appendChild(s);
}

// ── BANNERS DEMO (exibidos quando nenhum banner real está configurado) ──
const DEMO_BANNERS = {
    topo: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 728 90" style="width:100%;height:100%;display:block">
        <defs><linearGradient id="gt" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#1B3068"/><stop offset="100%" stop-color="#00B5AF"/></linearGradient></defs>
        <rect width="728" height="90" fill="url(#gt)"/>
        <circle cx="40" cy="45" r="28" fill="rgba(255,255,255,0.12)"/>
        <text x="40" y="52" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" fill="white">🏠</text>
        <text x="86" y="36" font-family="Arial Black,Arial,sans-serif" font-size="22" font-weight="900" fill="white">ImoveisPrime</text>
        <text x="86" y="57" font-family="Arial,sans-serif" font-size="13" fill="rgba(255,255,255,0.82)">Os melhores imóveis nas cidades que você deseja morar</text>
        <rect x="558" y="22" width="152" height="44" rx="9" fill="rgba(255,255,255,0.18)" stroke="rgba(255,255,255,0.6)" stroke-width="1.5"/>
        <text x="634" y="49" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="13" font-weight="900" fill="white">VER OFERTAS →</text>
        <text x="728" y="85" text-anchor="end" font-family="Arial,sans-serif" font-size="8" fill="rgba(255,255,255,0.3)">ANÚNCIO FICTÍCIO</text>
    </svg>`,

    esq: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 600" style="width:100%;height:100%;display:block">
        <defs><linearGradient id="ge" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#1B3068"/><stop offset="100%" stop-color="#142550"/></linearGradient></defs>
        <rect width="160" height="600" fill="url(#ge)"/>
        <circle cx="80" cy="-10" r="90" fill="rgba(0,181,175,0.15)"/>
        <circle cx="160" cy="600" r="70" fill="rgba(0,181,175,0.1)"/>
        <rect x="20" y="28" width="120" height="118" rx="14" fill="rgba(0,181,175,0.18)" stroke="rgba(0,181,175,0.45)" stroke-width="1.5"/>
        <text x="80" y="102" text-anchor="middle" font-size="50">🏦</text>
        <text x="80" y="182" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="15" font-weight="900" fill="white">BancoCidades</text>
        <text x="80" y="200" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.6)">Financiamento</text>
        <line x1="28" y1="218" x2="132" y2="218" stroke="rgba(0,181,175,0.4)" stroke-width="1"/>
        <circle cx="28" cy="246" r="4" fill="#00B5AF"/>
        <text x="40" y="250" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Taxa a partir de</text>
        <text x="40" y="265" font-family="Arial Black,Arial,sans-serif" font-size="14" fill="white">8,5% a.a.</text>
        <circle cx="28" cy="292" r="4" fill="#00B5AF"/>
        <text x="40" y="296" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Prazo até</text>
        <text x="40" y="311" font-family="Arial Black,Arial,sans-serif" font-size="14" fill="white">35 anos</text>
        <circle cx="28" cy="338" r="4" fill="#00B5AF"/>
        <text x="40" y="342" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Aprovação em</text>
        <text x="40" y="357" font-family="Arial Black,Arial,sans-serif" font-size="14" fill="white">24 horas</text>
        <line x1="28" y1="378" x2="132" y2="378" stroke="rgba(0,181,175,0.4)" stroke-width="1"/>
        <text x="80" y="406" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.6)">Financie seu imóvel</text>
        <text x="80" y="421" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.6)">na nova cidade</text>
        <rect x="15" y="445" width="130" height="40" rx="10" fill="#00B5AF"/>
        <text x="80" y="470" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="12" font-weight="900" fill="white">SIMULAR AGORA</text>
        <text x="80" y="530" text-anchor="middle" font-family="Arial,sans-serif" font-size="8" fill="rgba(255,255,255,0.28)">Banco fictício · Anúncio demo</text>
    </svg>`,

    dir: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 600" style="width:100%;height:100%;display:block">
        <defs><linearGradient id="gd" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#00695C"/><stop offset="100%" stop-color="#004D40"/></linearGradient></defs>
        <rect width="160" height="600" fill="url(#gd)"/>
        <circle cx="0" cy="0" r="90" fill="rgba(255,255,255,0.05)"/>
        <rect x="20" y="28" width="120" height="118" rx="14" fill="rgba(255,255,255,0.1)" stroke="rgba(255,255,255,0.2)" stroke-width="1.5"/>
        <text x="80" y="102" text-anchor="middle" font-size="50">🚛</text>
        <text x="80" y="182" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="13" font-weight="900" fill="white">MudançaFácil</text>
        <text x="80" y="200" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.6)">Mudanças Residenciais</text>
        <line x1="28" y1="218" x2="132" y2="218" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>
        <text x="22" y="246" font-family="Arial,sans-serif" font-size="13" fill="#80CBC4">✓</text>
        <text x="40" y="248" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Frete interestadual</text>
        <text x="22" y="276" font-family="Arial,sans-serif" font-size="13" fill="#80CBC4">✓</text>
        <text x="40" y="278" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Seguro incluso</text>
        <text x="22" y="306" font-family="Arial,sans-serif" font-size="13" fill="#80CBC4">✓</text>
        <text x="40" y="308" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Equipe especializada</text>
        <text x="22" y="336" font-family="Arial,sans-serif" font-size="13" fill="#80CBC4">✓</text>
        <text x="40" y="338" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.88)">Rastreamento GPS</text>
        <line x1="28" y1="358" x2="132" y2="358" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>
        <text x="80" y="390" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.6)">A partir de</text>
        <text x="80" y="418" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="22" font-weight="900" fill="white">R$ 890</text>
        <text x="80" y="435" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" fill="rgba(255,255,255,0.5)">interior de SP</text>
        <rect x="15" y="452" width="130" height="40" rx="10" fill="rgba(255,255,255,0.9)"/>
        <text x="80" y="477" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="11" font-weight="900" fill="#004D40">ORÇAR GRÁTIS</text>
        <text x="80" y="530" text-anchor="middle" font-family="Arial,sans-serif" font-size="8" fill="rgba(255,255,255,0.28)">Empresa fictícia · Anúncio demo</text>
    </svg>`,

    rod: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 728 90" style="width:100%;height:100%;display:block">
        <defs><linearGradient id="gr" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#6A1B9A"/><stop offset="60%" stop-color="#4527A0"/><stop offset="100%" stop-color="#1565C0"/></linearGradient></defs>
        <rect width="728" height="90" fill="url(#gr)"/>
        <text x="28" y="34" font-family="Arial Black,Arial,sans-serif" font-size="18" font-weight="900" fill="white">EscolaDigital</text>
        <text x="28" y="55" font-family="Arial,sans-serif" font-size="12" fill="rgba(255,255,255,0.8)">Cursos online para quem está mudando de cidade</text>
        <text x="28" y="73" font-family="Arial,sans-serif" font-size="10" fill="rgba(255,255,255,0.5)">Concursos · MBA · Requalificação profissional</text>
        <rect x="290" y="26" width="92" height="20" rx="10" fill="rgba(255,255,255,0.15)"/>
        <text x="336" y="40" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" fill="white">+5.000 cursos</text>
        <rect x="390" y="26" width="92" height="20" rx="10" fill="rgba(255,255,255,0.15)"/>
        <text x="436" y="40" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" fill="white">Certificado grátis</text>
        <rect x="290" y="52" width="92" height="20" rx="10" fill="rgba(255,255,255,0.15)"/>
        <text x="336" y="66" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" fill="white">100% online</text>
        <rect x="390" y="52" width="92" height="20" rx="10" fill="rgba(255,255,255,0.15)"/>
        <text x="436" y="66" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" fill="white">App mobile</text>
        <rect x="556" y="18" width="152" height="52" rx="10" fill="rgba(255,255,255,0.9)"/>
        <text x="632" y="40" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-size="12" font-weight="900" fill="#4527A0">7 DIAS GRÁTIS</text>
        <text x="632" y="56" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" fill="#6A1B9A">Sem cartão de crédito</text>
        <text x="720" y="86" text-anchor="end" font-family="Arial,sans-serif" font-size="8" fill="rgba(255,255,255,0.25)">ANÚNCIO FICTÍCIO</text>
    </svg>`
};

// anúncio direto vale se está ativo, tem imagem e está dentro do período
function bannerDiretoValido(r) {
    if (!r || !r.ativo || !RE_URL.test(r.imagem_url || '')) return false;
    const agora = Date.now();
    if (r.inicio && Date.parse(r.inicio) > agora) return false;
    if (r.fim && Date.parse(r.fim) < agora) return false;
    return true;
}

async function renderizarBanners() {
    const posicoes = {
        topo:  { containerId:'bannerTopo',  innerId:'bannerTopoInner',  altura:'90px',  ad:'display:block;width:100%;height:90px' },
        esq:   { containerId:'bannerEsq',   innerId:'bannerEsqInner',   altura:'600px', ad:'display:inline-block;width:160px;height:600px' },
        dir:   { containerId:'bannerDir',   innerId:'bannerDirInner',   altura:'600px', ad:'display:inline-block;width:160px;height:600px' },
        rod:   { containerId:'bannerRodape',innerId:'bannerRodapeInner',altura:'90px',  ad:'display:block;width:100%;height:90px' }
    };
    let banco = { linhas: {}, cliente: null };
    try { banco = await lerBannersDoBanco(); } catch (e) { /* sem banco: só demonstração */ }

    for (const [pos, cfg] of Object.entries(posicoes)) {
        try {
            const cont = document.getElementById(cfg.containerId);
            const inner = document.getElementById(cfg.innerId);
            if (!cont || !inner) continue;
            const r = banco.linhas[pos];
            // espaço desabilitado no painel: some do site
            if (r && r.exibir === false) { cont.style.display = 'none'; inner.innerHTML = ''; continue; }
            inner.style.height = cfg.altura;
            inner.removeAttribute('title');
            cont.style.display = 'block';

            if (bannerDiretoValido(r)) {
                // 1. anúncio direto: no tamanho exato do espaço (728×90 ou 160×600),
                //    centralizado, sem cortar; em tela menor diminui na mesma proporção.
                const [w, h] = TAMANHO_BANNER[pos];
                inner.className = 'banner-img';
                inner.style.height = 'auto';
                const img = `<img src="${escaparHtml(r.imagem_url)}" alt="${escaparHtml(r.alt || 'Anúncio')}" style="display:block;margin:0 auto;width:100%;max-width:${w}px;height:auto;max-height:${h}px;aspect-ratio:${w}/${h};object-fit:contain;border-radius:.75rem">`;
                inner.innerHTML = RE_URL.test(r.link || '')
                    ? `<a href="${escaparHtml(r.link)}" target="_blank" rel="noopener sponsored" style="display:block">${img}</a>`
                    : img;
            } else if (banco.cliente && RE_ADSENSE_SLOT.test(r?.adsense_slot || '')) {
                // 2. Google AdSense
                inner.className = 'rounded-xl overflow-hidden';
                inner.innerHTML = `<ins class="adsbygoogle" style="${cfg.ad}" data-ad-client="${banco.cliente}" data-ad-slot="${r.adsense_slot}"></ins>`;
                carregarScriptAdsense(banco.cliente);
                try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (e) {}
            } else {
                // 3. nada configurado no espaço: demonstração
                inner.className = 'rounded-xl overflow-hidden';
                inner.innerHTML = DEMO_BANNERS[pos] || '';
                if (!DEMO_BANNERS[pos]) cont.style.display = 'none';
            }
        } catch(e) {}
    }
}
