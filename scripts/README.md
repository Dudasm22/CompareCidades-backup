# Scripts de carga (fontes que não rodam dentro do banco)

Fontes que publicam arquivos grandes (zip/csv/xlsx) ou sites que não dá para consultar de dentro
do banco são processadas aqui. Cada script baixa o arquivo oficial, processa e **gera um `.sql`**
em `supabase/cargas/`. Nenhum script acessa o banco nem usa chaves.

Requisito: Node 18 ou mais novo, sem `npm install`.

| Script | Fonte | Indicadores | Gera |
|---|---|---|---|
| `ibge-sedes.js` | IBGE — Localidades do Brasil (shapefile) | coordenadas → `capNome`, `capKm`, `cidades_proximas` | `ibge_sedes.sql` |
| `anatel-ddd.js` | Anatel — PGCN.csv | `ddd` | `anatel_ddd.sql` |
| `tse-prefeitos.js` | TSE — candidatos eleitos + tabela TSE→IBGE | `prefeito` | `tse_prefeitos.sql` |
| `tesouro-capag.js` ✋ | Tesouro — CAPAG Municípios (endividamento DC ÷ RCL e nota) | `divida_publica` | `tesouro_capag.sql` |
| `datasus-vitais.js` | DATASUS TabNet — SINASC e SIM (último ano definitivo) | `natal`, `mort`, `hom` | `datasus_vitais.sql` |
| `cnes-hospitais.js` | DATASUS — CNES (cadastro de estabelecimentos) | `hospPub`, `hospPriv` | `cnes_hospitais.sql` |
| `inep-ideb.js` | INEP — IDEB anos iniciais, rede pública | `ideb` | `inep_ideb.sql` |
| `inep-escolas.js` | INEP — Censo Escolar (só a tabela de escolas, por HTTP Range) | `escPub`, `escPriv` | `inep_escolas.sql` |
| `inep-superior.js` | INEP — Censo da Educação Superior (só o cadastro de cursos) | `facPub`, `facPriv` | `inep_superior.sql` |
| `sinisa-esgoto.js` ✋ | SINISA (Min. das Cidades) — IES0001 | `san` | `sinisa_esgoto.sql` |
| `ibge-munic.js` | IBGE — MUNIC (guarda municipal; bibliotecas) | `efet`, `bib` | `ibge_munic.sql` |
| `ancine-cinemas.js` | ANCINE — salas e complexos | `cine` | `ancine_cinemas.sql` |
| `anac-aeroportos.js` | ANAC — aeródromos públicos + VRA (12 meses) | `aero` | `anac_aeroportos.sql` |
| `inmet-clima.js` | INMET — Normais 1991–2020 | `climPri`, `climVer`, `climOut`, `climInv` | `inmet_clima.sql` |
| `anp-combustiveis.js` ✋ | ANP — preços mensais por município (**parcial**, ~420 municípios) | `cGas`, `cAlc` | `anp_combustiveis.sql` |
| `dieese-cesta.js` | DIEESE — cesta básica (**parcial**, capitais) | `cCesta` | `dieese_cesta.sql` |

✋ = gerado no **seu computador** (runner do GitHub instalado nele, veja abaixo): o gov.br corta a
conexão vinda dos servidores do GitHub, que ficam nos EUA.

Todos descobrem sozinhos a versão mais recente da fonte. Rodar de novo sem novidade
não grava nada: o banco registra "sem novidade" em `execucoes` e em `fontes_dados`.
Fontes **parciais** gravam onde existe dado gratuito; o resto fica para a IA, que pula
município × indicador com `fonte_gratuita` (veja `supabase/README.md`).

Teste sem internet (arquivo já baixado): `node scripts/inep-escolas.js --arquivo Tabela_Escola_2025.csv`
(vale para os scripts que aceitam `--arquivo`: INEP, SINISA, CNES, ANCINE, CAPAG, ANP).

**Certificados:** `scripts/certs/` guarda certificados intermediários **públicos** que alguns
servidores do governo não enviam (ex.: `download.inep.gov.br`, cadeia RNP → GlobalSign).
Os scripts os usam automaticamente.

**Bloqueio temporário:** alguns portais (ex.: INEP) bloqueiam o IP por algumas horas depois de
muitos downloads seguidos e devolvem uma página "Request Rejected". O script falha com essa
mensagem; basta rodar de novo mais tarde (o workflow tenta todo mês).

## Tesouro, SINISA e ANP: runner do GitHub no seu computador (grátis)

Os servidores do gov.br (Tesouro Transparente, Ministério das Cidades, ANP) cortam a conexão vinda
do GitHub Actions, que roda nos EUA. Para continuar automático e sem custo, o workflow tem um job
que roda **no seu computador** (no Brasil) só para **baixar e gerar** os `.sql` dessas 3 fontes —
ele precisa apenas do Node e **não usa a senha do banco**. Um segundo job, no GitHub, aplica os
`.sql` no banco com o secret, como nas outras fontes.

### Instalar o runner (uma vez, ~10 minutos)

1. GitHub → repositório → **Settings → Actions → Runners → New self-hosted runner** →
   escolha **Windows** e **x64**.
2. Abra o **PowerShell como administrador** (menu Iniciar → digite PowerShell → botão direito →
   *Executar como administrador*) e rode, **na ordem**, os comandos que a página mostra em
   *Download* (cria `C:actions-runner`, baixa e extrai o runner).
3. Rode o comando de *Configure* que a página mostra (`./config.cmd --url … --token …`; o token
   vale por 1 hora). Nas perguntas:
   - *runner group*, *name*, *labels* e *work folder*: só **Enter** (o padrão serve; o rótulo
     `Windows` já vem junto);
   - **Would you like to run the runner as service? → Y** (assim ele liga sozinho com o Windows,
     mesmo sem você entrar na conta);
   - conta do serviço: **Enter** (NETWORK SERVICE).
4. Volte em **Settings → Actions → Runners**: o runner aparece como **Idle** (verde).

Pronto. Requisitos: Node instalado para todos os usuários (o instalador padrão do nodejs.org já faz
isso) e o computador **ligado com internet em algum momento depois do dia 6** — o job espera na
fila até 24 h. Repositório **privado** (é o caso): runner no próprio PC só é seguro em repositório
privado.

Se o computador ficar desligado, o resumo do job "Gov.br — aplicar no banco" mostra ❌ com
"não chegou — o computador estava desligado"; aí é só clicar em **Run workflow** quando ligar
(ou usar o plano B abaixo). Ao rodar pelo botão dá para desmarcar "Rodar também Tesouro, SINISA e
ANP" se o computador não estiver disponível.

### Plano B: na mão (sem o runner)

```powershell
node scripts/cargas-manuais.js
```
Ele roda os 3 scripts e gera **um único arquivo**, `supabase/cargas/cargas_manuais.sql` (~1 MB).
Abra no VS Code, copie tudo (Ctrl+A, Ctrl+C), cole no **SQL Editor** do Supabase e clique em **Run**.

Frequência real: ANP todo mês; Tesouro CAPAG ~3x por ano; SINISA 1x por ano. Rodar todo mês
é seguro: o que não mudou fica "sem novidade" e não grava nada.

## Automático: GitHub Actions (todo dia 6)

O workflow [`.github/workflows/dados-abertos.yml`](../.github/workflows/dados-abertos.yml) roda
os scripts acima todo **dia 6 às 06:00 UTC (03:00 em Brasília)**, depois do pg_cron do dia 5,
aplica cada `.sql` no banco com `psql` (os ✋ são gerados no seu computador, veja acima) e, no fim, chama `public.finalizar_cargas()` (rankings e
liberação de valores gratuitos desatualizados). Se um script falhar, os outros rodam mesmo assim e
o job termina como **falha** no fim (o GitHub avisa por e-mail). O resumo do job mostra, por
fonte: status, período, municípios e alterados.

### 1. Cadastrar o secret `SUPABASE_DB_URL` (uma vez)

1. No Supabase, abra o projeto e clique em **Connect** → **Direct** → método **Session pooler**.
2. Copie a URI. Ela tem este formato:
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
a branch `main` → **Run workflow**. Em ~20–40 minutos o resultado aparece no resumo do job.
O agendamento automático só vale quando o workflow está na branch padrão (`main`).

No banco, rodadas agendadas ficam com origem `agendada` em `execucoes`; as do botão, `manual`.

## Alternativa manual (sem GitHub)

Rode o script no seu computador e cole o `.sql` gerado no **SQL Editor** do Supabase → **Run**:

```bash
node scripts/ibge-sedes.js      # depois cole supabase/cargas/ibge_sedes.sql
node scripts/inep-ideb.js       # depois cole supabase/cargas/inep_ideb.sql
# … (um por fonte, tabela acima)
```

Depois de colar as cargas, rode `select public.finalizar_cargas();` para recalcular os rankings.
Os `.sql` gerados não vão para o Git (`.gitignore`): são regenerados a cada rodada.

`scripts/ci/` tem dois auxiliares usados só pelo workflow: `mascarar-conexao.js` (esconde a
conexão no log) e `resumo-cargas.js` (monta o resumo e decide se o job falhou).
