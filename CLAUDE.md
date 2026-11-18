# CLAUDE.md

## Regras de Git (obrigatório)

- **Nunca faça commits** em nenhuma branch deste repositório. O usuário faz todos os commits manualmente.
- Nunca adicione tags/trailers de coautoria (ex.: `Co-Authored-By: Claude`) ou qualquer atribuição ao Claude em commits, PRs ou mensagens.
- Também não faça `git push`, `git commit --amend`, rebase ou qualquer operação que crie ou reescreva commits.
- Pode usar comandos de leitura (`git status`, `git diff`, `git log`) livremente.

## Nomes de branch (obrigatório)

- Nunca use nomes gerados automaticamente como `claude/peaceful-einstein-5ytkxa`.
- Use nomes descritivos, em minúsculas, com hífens, no formato `tipo/descricao-curta`:
  - `feature/...` para funcionalidades novas (ex.: `feature/supabase-banco`, `feature/login-admin`, `feature/coleta-ia`)
  - `fix/...` para correções (ex.: `fix/exportacao-excel`)
  - `chore/...` para organização, configuração e manutenção (ex.: `chore/estrutura-projeto`)
  - `docs/...` para documentação
- Ao começar uma tarefa, sugira o nome da branch ao usuário. Criar a branch (`git checkout -b`) é permitido; commits e push continuam com o usuário.
