# Autenticação — notas operacionais

## Sessão e cookie
- A sessão é um JWT HS256 enviado apenas no cookie HttpOnly e SameSite=Strict (nunca no corpo).
- `AUTH_COOKIE_SECURE=true` adiciona `Secure` e usa o prefixo `__Host-lr_session`.
- **Produção:** com `NODE_ENV=production`, a aplicação **não inicia** se `AUTH_COOKIE_SECURE`
  não for `true`. Em desenvolvimento local (HTTP), `false` continua permitido.

## Logout global via `User.updatedAt`
O JWT carrega `sv` = `User.updatedAt` (ms) no momento do login. Em cada requisição protegida, o
usuário é relido do banco e a sessão só é aceita se `active = true` e `updatedAt` ainda for igual a `sv`.

- `POST /auth/logout` avança `updatedAt` (no mínimo +1 ms) e revoga **todas** as sessões do usuário,
  em todos os dispositivos. Não há logout só do dispositivo atual.
- **Efeito colateral:** **qualquer** atualização da linha `User` (nome, perfil, senha, ativação)
  também altera `updatedAt` e encerra todas as sessões do usuário. É desejável para troca de senha,
  de perfil ou desativação; para edições cosméticas (por exemplo, o nome), o usuário precisa fazer login de novo.
- A revogação fica no banco: vale após reinícios e para todas as instâncias. Não há lista de tokens.
- Desativar um usuário (`active = false`) bloqueia o acesso na requisição seguinte, mesmo com token válido.

## Rate limiting do login (`POST /auth/login`)
Três janelas deslizantes, de `LOGIN_RATE_TTL_SECONDS` cada, aplicadas juntas:

| Limite | Chave | Padrão |
|---|---|---|
| `LOGIN_RATE_LIMIT_PER_IP` | IP | 20 |
| `LOGIN_RATE_LIMIT_PER_ACCOUNT` | IP + login normalizado | 5 |
| `LOGIN_RATE_LIMIT_PER_ACCOUNT_GLOBAL` | login normalizado (qualquer IP) | 10 |

- **Normalização:** o login é normalizado (`trim` + minúsculas). Valores inválidos (não string,
  vazios ou com mais de 64 caracteres) caem num único balde e não criam chaves novas.
- **Sem enumeração:** logins existentes e inexistentes são contados da mesma forma e recebem as
  mesmas respostas (401 genérico e depois 429).
- **Sem bloqueio permanente:** o bloqueio dura no máximo uma janela, e a conta volta a funcionar
  sozinha depois dela.
- **Trade-off:** o limite global por conta permite que um terceiro atrase o login de uma conta
  conhecida por até uma janela. Esse é o custo de frear tentativas distribuídas, e o atraso é
  sempre temporário.
- **IP real:** atrás de um proxy reverso, configure `TRUST_PROXY`. Sem isso, todos os clientes
  aparecem com o IP do proxy. Com `TRUST_PROXY=true` atrás de algo que não reescreve
  `X-Forwarded-For`, o cliente pode falsificar o próprio IP, mas os limites por conta continuam valendo.

### Limitação: armazenamento em memória
Os contadores ficam na memória do processo (`ThrottlerStorageService` do `@nestjs/throttler`):
- São zerados a cada reinício ou deploy.
- Com mais de uma instância, cada uma conta separadamente, e o limite efetivo se multiplica pelo
  número de instâncias.
- A memória é limitada: as chaves expiradas são removidas periodicamente. O número de chaves vivas
  depende das requisições recebidas dentro da janela, e cada IP pode criar no máximo
  `LOGIN_RATE_LIMIT_PER_IP` chaves de conta por janela.

Para escalar horizontalmente, use um storage compartilhado (por exemplo, Redis) no `ThrottlerModule`.

## Gestão de funcionários (`/employees`, somente OWNER)
- Todas as rotas exigem `OWNER` (`@Roles('OWNER')` no controller). MANAGER e SELLER recebem 403
  e requisições anônimas recebem 401. A tela `/admin/funcionarios` e o menu só aparecem para o OWNER,
  mas é a API que garante a regra.
- Só existem os perfis `MANAGER` e `SELLER` neste módulo. Não é possível criar, promover, rebaixar,
  desativar nem redefinir a senha de um `OWNER`. As consultas de escrita também filtram
  `role IN ('MANAGER','SELLER')`, então uma falha na camada de serviço não alcança o proprietário.
  O cadastro do primeiro proprietário continua sendo feito só por `npm run owner:create`.
- Ninguém é excluído: desativar (`active = false`) bloqueia o login e preserva os vínculos
  (vendas, movimentações, reservas, vendas em espera).
- Senhas: Argon2id (`PasswordService`), com a mesma política do `owner:create` (12–256 caracteres,
  sem espaços nas pontas). Trafegam só no corpo das requisições, nunca na URL, não são registradas em
  log e nunca são devolvidas. `passwordHash` nem é lido pelas consultas do módulo.
- **Sessões:** toda alteração (dados, perfil, ativação, senha) avança `User.updatedAt`, o carimbo
  de sessão descrito acima. Por isso:
  - mudar o perfil encerra as sessões antigas, e o novo perfil só vale depois de um novo login;
  - desativar recusa a próxima requisição, mesmo com um token válido;
  - reativar não devolve a validade às sessões anteriores;
  - redefinir a senha encerra todas as sessões;
  - editar só o nome ou o login também encerra as sessões (efeito colateral já documentado acima).
- **Concorrência:** `version` (= `updatedAt` em ms) é enviado em cada alteração. Uma escrita com
  versão antiga é recusada com `409 EMPLOYEE_STALE`, sem sobrescrever nada. Logins duplicados,
  inclusive em requisições simultâneas, são barrados pelo índice único (`409 LOGIN_TAKEN`).

### Proposta para etapa posterior: troca de senha no primeiro acesso
Exigir que o funcionário troque a senha no primeiro acesso, ou depois de uma redefinição, precisa de:
- uma coluna `User.mustChangePassword boolean NOT NULL DEFAULT false`, ou seja, uma migration;
- a sinalização `true` ao criar ou redefinir a senha;
- uma rota autenticada `POST /auth/password` (senha atual + nova senha);
- um guard que, enquanto a flag estiver ativa, só permita `/auth/me`, `/auth/logout` e essa rota;
- a tela correspondente no painel.

Ficou fora desta etapa para não exigir migration nem mudar o fluxo de login.
