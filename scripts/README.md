# Scripts de carga (fontes que não rodam dentro do banco)

Fontes que publicam arquivos grandes (zip/csv/shapefile) são processadas aqui, no seu computador.
Cada script baixa o arquivo oficial, processa e **gera um `.sql`** em `supabase/cargas/`.
Você cola esse `.sql` no **SQL Editor** do Supabase e clica em **Run**.
Nenhum script acessa o banco nem usa chaves.

Requisito: Node 18 ou mais novo, sem `npm install`.

| Script | Fonte | Indicadores | Gera | Quando rodar |
|---|---|---|---|---|
| `node scripts/ibge-sedes.js` | IBGE — Localidades do Brasil (shapefile, ~5 MB) | coordenadas das sedes → `capNome`, `capKm`, `cidades_proximas` | `supabase/cargas/ibge_sedes.sql` | 1x por ano (o IBGE atualiza raramente) |
| `node scripts/anatel-ddd.js` | Anatel — PGCN.csv | `ddd` | `supabase/cargas/anatel_ddd.sql` | 1x por ano |
| `node scripts/tse-prefeitos.js` | TSE — consulta_cand_AAAA.zip (~80 MB) + tabela TSE→IBGE | `prefeito` | `supabase/cargas/tse_prefeitos.sql` | 1x por mês (pega eleições suplementares) |

Todos descobrem sozinhos a versão mais recente da fonte. Rodar de novo sem novidade
não grava nada: o banco registra "sem novidade" em `execucoes` e em `fontes_dados`.

Os `.sql` gerados não vão para o Git (`.gitignore`): são regenerados a cada rodada.
