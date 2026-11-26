#!/usr/bin/env bash
# Uso só no GitHub Actions (Linux). Aplica no banco os .sql de supabase/cargas/ e, no fim,
# roda public.finalizar_cargas() (rankings + liberação para a IA).
#
#   bash scripts/ci/aplicar-cargas.sh --gerar script:arquivo ...   roda node scripts/<script>.js
#                                                                   e aplica supabase/cargas/<arquivo>.sql
#   bash scripts/ci/aplicar-cargas.sh script:arquivo ...           só aplica (o .sql veio pronto de
#                                                                   outro job, ex.: o runner no seu PC)
#
# Para cada fonte grava resultados/<arquivo>.estado|.json|.err, lidos por resumo-cargas.js.
# Precisa de SUPABASE_DB_URL e CC_ORIGEM no ambiente.
#
# O GitHub roda os passos com "bash -e": qualquer comando com erro encerraria o loop e as fontes
# seguintes ficariam "não rodou". +e desliga isso; cada fonte é tratada abaixo e quem decide se o
# job falhou é o resumo.
set +e
set -uo pipefail

gerar=0
if [ "${1:-}" = "--gerar" ]; then gerar=1; shift; fi
mkdir -p resultados

for item in "$@"; do
  script="${item%%:*}"
  fonte="${item##*:}"
  sql="supabase/cargas/${fonte}.sql"
  echo "::group::${fonte}"
  if [ "${gerar}" -eq 1 ]; then
    rm -f "${sql}"
    node "scripts/${script}.js" 2> "resultados/${fonte}.err"
    codigo=$?
    cat "resultados/${fonte}.err"   # avisos do script (ex.: municípios sem correspondência)
  elif [ -s "${sql}" ]; then
    codigo=0
    : > "resultados/${fonte}.err"
  else
    codigo=1
    echo "ERRO: ${fonte}.sql não chegou — o computador (runner) estava desligado/offline ou o script falhou lá; veja o job 'Gov.br — gerar no seu computador' ou rode à mão: node scripts/cargas-manuais.js" > "resultados/${fonte}.err"
    cat "resultados/${fonte}.err"
  fi

  if [ "${codigo}" -ne 0 ]; then
    echo "erro_script" > "resultados/${fonte}.estado"
    echo "::error::${fonte}: o script falhou"
  elif ! psql "${SUPABASE_DB_URL}" -X -q -t -A -v ON_ERROR_STOP=1 \
         -c "set statement_timeout = '15min'" \
         -c "set cc.origem = '${CC_ORIGEM}'" \
         -f "${sql}" \
         > "resultados/${fonte}.json" 2> "resultados/${fonte}.err"; then
    cat "resultados/${fonte}.err"
    echo "erro_banco" > "resultados/${fonte}.estado"
    echo "::error::${fonte}: o psql falhou ao aplicar o .sql"
  else
    echo "aplicado" > "resultados/${fonte}.estado"
    cat "resultados/${fonte}.json"
  fi
  echo "::endgroup::"
done

# rankings (dependem de IDEB, homicídios, esgoto e desemprego) e liberação para a IA de
# valores gratuitos que ficaram mais de 2 períodos sem atualização
echo "::group::finalizar"
if psql "${SUPABASE_DB_URL}" -X -q -t -A -v ON_ERROR_STOP=1 \
     -c "set statement_timeout = '15min'" \
     -c "select jsonb_build_array(r -> 'rankings', jsonb_build_object('fonte', 'liberados_para_ia', 'status', 'sucesso', 'municipios', (r ->> 'liberados_para_ia')::int, 'alterados', (r ->> 'liberados_para_ia')::int)) from (select public.finalizar_cargas('${CC_ORIGEM}') r) s" \
     > resultados/finalizar.json 2> resultados/finalizar.err; then
  echo "aplicado" > resultados/finalizar.estado
  cat resultados/finalizar.json
else
  cat resultados/finalizar.err
  echo "erro_banco" > resultados/finalizar.estado
  echo "::error::finalizar_cargas falhou"
fi
echo "::endgroup::"
# nunca falha aqui: quem decide é o passo do resumo (assim todas as fontes rodam)
exit 0
