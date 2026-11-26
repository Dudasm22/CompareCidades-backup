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
        sb.from('banners').select('posicao,imagem_url,link,alt,ativo,inicio,fim,adsense_slot'),
        sb.from('configuracoes').select('valor').eq('chave', 'adsense').maybeSingle()
    ]);
    const linhas = {};
    (b.data || []).forEach(r => { linhas[r.posicao] = r; });
    const cliente = c.data?.valor?.cliente;
    return { linhas, cliente: RE_ADSENSE_CLIENTE.test(cliente || '') ? cliente : null };
}

function mensagemBanner(texto, ok) {
    const fb = document.getElementById('bannerFeedback');
    if (!fb) return;
    fb.className = 'mt-4 text-xs font-bold rounded-lg px-4 py-3 flex items-center gap-2 border ' +
        (ok ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-600');
    fb.innerHTML = `<i class="fa-solid ${ok ? 'fa-circle-check' : 'fa-circle-exclamation'}"></i> ${escaparHtml(texto)}`;
    clearTimeout(mensagemBanner._t);
    if (ok) mensagemBanner._t = setTimeout(() => fb.classList.add('hidden'), 4000);
}

// Painel: preenche os campos com o que está no banco
async function carregarBannersAdmin() {
    try {
        const { linhas, cliente } = await lerBannersDoBanco();
        const campoCliente = document.getElementById('adsenseCliente');
        if (campoCliente) campoCliente.value = cliente || '';
        for (const pos of POSICOES_BANNER) {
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
        }
    } catch (e) {
        mensagemBanner('Não foi possível carregar os banners do banco.', false);
    }
}

async function salvarBanner(pos) {
    const img = document.getElementById(`b_${pos}_img`).value.trim();
    const link = document.getElementById(`b_${pos}_link`).value.trim();
    const alt = document.getElementById(`b_${pos}_alt`).value.trim();
    const ativo = document.getElementById(`b_${pos}_ativo`).checked;
    const slot = document.getElementById(`b_${pos}_adslot`).value.replace(/\s/g, '');
    const nome = 'Banner ' + NOMES_BANNER[pos];

    if (img && !RE_URL.test(img)) return mensagemBanner(`${nome}: a URL da imagem precisa começar com https://`, false);
    if (link && !RE_URL.test(link)) return mensagemBanner(`${nome}: o link de destino precisa começar com https://`, false);
    if (ativo && !img) return mensagemBanner(`${nome}: para ativar o anúncio direto, informe a URL da imagem.`, false);
    if (slot && !RE_ADSENSE_SLOT.test(slot)) return mensagemBanner(`${nome}: o ID do bloco do AdSense tem só números (ex.: 1234567890).`, false);

    try {
        const { data, error } = await sb.from('banners').upsert({
            posicao: pos, imagem_url: img || null, link: link || null, alt: alt || null,
            ativo, adsense_slot: slot || null
        }, { onConflict: 'posicao' }).select('posicao');
        if (error) throw new Error(error.message);
        if (!data || !data.length) throw new Error('sem permissão de administrador');
        try { localStorage.removeItem(`banner_${pos}`); } catch (e) {}
        mensagemBanner(`${nome} salvo — já aparece para todos os visitantes.`, true);
        renderizarBanners();
    } catch (e) {
        mensagemBanner(`${nome} não foi salvo: ${e.message}`, false);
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
            inner.style.height = cfg.altura;
            inner.removeAttribute('title');
            cont.style.display = 'block';

            if (bannerDiretoValido(r)) {
                // 1. anúncio direto
                inner.className = 'banner-img rounded-xl overflow-hidden';
                const img = `<img src="${escaparHtml(r.imagem_url)}" alt="${escaparHtml(r.alt || 'Anúncio')}" style="width:100%;height:100%;object-fit:cover">`;
                inner.innerHTML = RE_URL.test(r.link || '')
                    ? `<a href="${escaparHtml(r.link)}" target="_blank" rel="noopener sponsored" style="display:block;width:100%;height:100%">${img}</a>`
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
