// ===================== BANNERS =====================
function salvarBanner(pos) {
    try {
        const img = document.getElementById(`b_${pos}_img`).value.trim();
        const link = document.getElementById(`b_${pos}_link`).value.trim();
        const alt = document.getElementById(`b_${pos}_alt`).value.trim();
        const ativo = document.getElementById(`b_${pos}_ativo`).checked;
        localStorage.setItem(`banner_${pos}`, JSON.stringify({img,link,alt,ativo}));
        renderizarBanners();
        const fb = document.getElementById('bannerFeedback');
        fb.classList.remove('hidden');
        setTimeout(()=>fb.classList.add('hidden'),3000);
    } catch(e) { alert('Erro ao salvar banner.'); }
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

function renderizarBanners() {
    const posicoes = {
        topo:  { containerId:'bannerTopo',  innerId:'bannerTopoInner',  altura:'90px',  largura:'100%' },
        esq:   { containerId:'bannerEsq',   innerId:'bannerEsqInner',   altura:'600px', largura:'160px' },
        dir:   { containerId:'bannerDir',   innerId:'bannerDirInner',   altura:'600px', largura:'160px' },
        rod:   { containerId:'bannerRodape',innerId:'bannerRodapeInner',altura:'90px',  largura:'100%' }
    };
    for (const [pos, cfg] of Object.entries(posicoes)) {
        try {
            const dados = JSON.parse(localStorage.getItem(`banner_${pos}`)||'null');
            const cont = document.getElementById(cfg.containerId);
            const inner = document.getElementById(cfg.innerId);
            if (!cont || !inner) continue;
            if (dados && dados.ativo && dados.img) {
                inner.className = 'banner-img rounded-xl overflow-hidden';
                inner.style.height = cfg.altura;
                inner.innerHTML = dados.link
                    ? `<a href="${dados.link}" target="_blank" rel="noopener" style="display:block;width:100%;height:100%"><img src="${dados.img}" alt="${dados.alt||''}" style="width:100%;height:100%;object-fit:cover"></a>`
                    : `<img src="${dados.img}" alt="${dados.alt||''}" style="width:100%;height:100%;object-fit:cover">`;
                cont.style.display = 'block';
                // Preencher campos do admin
                if(document.getElementById(`b_${pos}_img`)) { document.getElementById(`b_${pos}_img`).value = dados.img; document.getElementById(`b_${pos}_link`).value = dados.link||''; document.getElementById(`b_${pos}_alt`).value = dados.alt||''; document.getElementById(`b_${pos}_ativo`).checked = dados.ativo; }
            } else if (dados && !dados.ativo) {
                cont.style.display = 'none';
            } else {
                // Sem banner configurado: exibe demo
                const demo = DEMO_BANNERS[pos];
                if (demo) { inner.innerHTML = demo; inner.style.height = cfg.altura; inner.className = 'rounded-xl overflow-hidden'; cont.style.display = 'block'; }
                else { cont.style.display = 'none'; }
            }
        } catch(e) {}
    }
}
