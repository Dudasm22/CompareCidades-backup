# Scripts de carga (fontes que não rodam dentro do banco)

Fontes que publicam arquivos grandes (zip/csv/shapefile) são processadas fora do banco.
Cada script baixa o arquivo oficial, processa e **gera um `.sql`** em `supabase/cargas/`.
Nenhum script acessa o banco nem usa chaves.

Requisito: Node 18 ou mais novo, sem `npm install`.

| Script | Fonte | Indicadores | Gera |
|---|---|---|---|
| `node scripts/ibge-sedes.js` | IBGE — Localidades do Brasil (shapefile, ~5 MB) | coordenadas das sedes → `capNome`, `capKm`, `cidades_proximas` | `supabase/cargas/ibge_sedes.sql` |
| `node scripts/anatel-ddd.js` | Anatel — PGCN.csv | `ddd` | `supabase/cargas/anatel_ddd.sql` |
| `node scripts/tse-prefeitos.js` | TSE — consulta_cand_AAAA.zip (~80 MB) + tabela TSE→IBGE | `prefeito` | `supabase/cargas/tse_prefeitos.sql` |

Todos descobrem sozinhos a versão mais recente da fonte. Rodar de novo sem novidade
não grava nada: o banco registra "sem novidade" em `execucoes` e em `fontes_dados`.

## Automático: GitHub Actions (todo dia 6)

O workflow [`.github/workflows/dados-abertos.yml`](../.github/workflows/dados-abertos.yml) roda
os 3 scripts todo **dia 6 às 06:00 UTC (03:00 em Brasília)**, depois do pg_cron do dia 5, e
aplica cada `.sql` no banco com `psql`. Se um script falhar, os outros rodam mesmo assim e o
job termina como **falha** no fim (o GitHub avisa por e-mail). O resumo do job mostra, por
fonte: status, período, municípios e alterados.

### 1. Cadastrar o secret `SUPABASE_DB_URL` (uma vez)

1. No Supabase, abra o projeto e clique em **Connect** (topo da página).
2. Em **Connection String**, escolha **Session pooler** e copie a URI. Ela tem este formato:
   `postgresql://postgres.<ref-do-projeto>:[YOUR-PASSWORD]@aws-0-<regiao>.pooler.supabase.com:5432/postgres`
3. Troque `[YOUR-PASSWORD]` (com os colchetes) pela senha do banco
   (*Project Settings → Database → Reset database password* se não lembrar).
   Se a senha tiver caracteres especiais (`@ : / ? # [ ] %`), codifique-os em URL
   (ex.: `@` → `%40`) — ou gere uma senha só com letras e números.
4. No GitHub: repositório → **Settings → Secrets and variables → Actions → New repository secret**.
   Nome: `SUPABASE_DB_URL`. Valor: a URI completa. **Add secret**.

A URI fica só no secret: o workflow nunca a imprime (o GitHub mascara o secret, e o
workflow mascara também host, usuário e senha separadamente).

### 2. Rodar manualmente

GitHub → aba **Actions** → **Cargas de dados abertos** (à esquerda) → **Run workflow** → escolha
a branch `main` → **Run workflow**. Em ~5–10 minutos o resultado aparece no resumo do job.
O agendamento automático só vale quando o workflow está na branch padrão (`main`).

No banco, rodadas agendadas ficam com origem `agendada` em `execucoes`; as do botão, `manual`.

## Alternativa manual (sem GitHub)

Rode o script no seu computador e cole o `.sql` gerado no **SQL Editor** do Supabase → **Run**:

```bash
node scripts/ibge-sedes.js      # depois cole supabase/cargas/ibge_sedes.sql
node scripts/anatel-ddd.js      # depois cole supabase/cargas/anatel_ddd.sql
node scripts/tse-prefeitos.js   # depois cole supabase/cargas/tse_prefeitos.sql
```

Os `.sql` gerados não vão para o Git (`.gitignore`): são regenerados a cada rodada.

`scripts/ci/` tem dois auxiliares usados só pelo workflow: `mascarar-conexao.js` (esconde a
conexão no log) e `resumo-cargas.js` (monta o resumo e decide se o job falhou).
