# Central Administrativa PulsoBit

## Arquitetura

A central é um servidor Node.js privado, separado do build público. A interface usa
HTML, CSS e JavaScript nativos. O servidor escuta exclusivamente em loopback
(`127.0.0.1:4100` por padrão) e reutiliza os repositórios existentes de radar,
newsroom, editorial, automação e armazenamento.

Credenciais, sessões e auditoria ficam em `admin-control.sqlcipher`, um banco SQLCipher
separado no diretório persistente. A chave do banco administrativo é derivada da chave
operacional existente com HKDF; não há chave padrão, senha padrão nem duplicação do
banco editorial.

## Inicialização segura no Windows

Pré-requisitos locais: Node.js 24 ou superior, PowerShell, dependências já instaladas
por `npm ci` e o arquivo `.env` existente com `PULSO_STORAGE_KEY`. O banco operacional
deve estar ativo e íntegro. `PULSO_DATA_ROOT` é opcional no ambiente local; quando
definido, deve ser uma variável de processo, não uma linha do `.env`.

No PowerShell, a partir da raiz do projeto:

```powershell
Set-Location D:\Projetos\Web\pulso-digital
node --version
npm run storage -- verify
npm run admin:create-user -- operador
```

O comando solicita a senha e a confirmação no terminal, sem aceitar senha por argumento
e sem exibir os caracteres digitados. A senha deve ter entre 12 e 200 caracteres. Uma
vez criada a primeira credencial, o comando não permite criar outra silenciosamente.

Inicie o painel:

```powershell
npm run admin:start
```

Abra:

```text
http://127.0.0.1:4100/
```

Para abrir o endereço pelo próprio PowerShell:

```powershell
Start-Process "http://127.0.0.1:4100/"
```

Para encerrar sem perder dados, pressione `Ctrl+C` no terminal que executa o painel e
aguarde o processo terminar. Para reiniciar, execute novamente `npm run admin:start`;
sessões persistidas, auditoria e preferências permanecem no banco administrativo.
O endereço escuta somente em loopback e não deve ser exposto à internet.

O backup existente inclui `admin-control.sqlcipher` de forma cifrada e autenticada.
Antes de criá-lo, encerre o painel com `Ctrl+C` para evitar copiar o banco enquanto há
escrita administrativa. Exemplo com automação já pausada:

```powershell
npm run ops:backup -- create --output-dir D:\Backups\PulsoBit
```

O arquivo de backup não contém a chave. Guarde a chave operacional separadamente do
arquivo `.pulsobackup`; sem ela, nem o banco operacional nem o administrativo podem ser
recuperados.

O painel não deve ser exposto diretamente à internet. Uma futura publicação atrás de
HTTPS exigirá reverse proxy, origem restrita, autenticação adicional e configuração
explícita de cookies seguros.

## Segurança

- Senhas usam `scrypt` com salt individual e comparação em tempo constante.
- Sessões usam token aleatório; somente o hash do token é persistido.
- Cookie de sessão é `HttpOnly` e `SameSite=Strict`; `Secure` é ativado em HTTPS.
- Token CSRF é mantido em memória e exigido em todas as mutações.
- Login aplica rate limiting persistido por hash de usuário e IP.
- Host e Origin são validados.
- CSP, `X-Frame-Options`, `nosniff`, `no-referrer` e `no-store` são enviados.
- Entradas têm tipos, tamanhos e intervalos validados.
- SQL usa parâmetros vinculados.
- Valores de variáveis e chaves nunca aparecem nas respostas, logs ou auditoria.
- Ações sensíveis exigem confirmação e geram evento administrativo.

## Funções disponíveis

- Dashboard com indicadores reais do banco operacional local.
- Radar paginado, filtros, detalhe, seleção, descarte e reavaliação.
- Redação consultável, edição controlada de título/resumo e validação determinística.
- Imagens privadas com metadados e manifesto de direitos.
- Catálogo de publicações existentes, sem alteração real.
- Automação consultável, pausa e simulação de planejamento; retomada real bloqueada.
- Jobs com título da pauta, tradução de etapas, tentativas restantes, próxima tentativa
  e reprocessamento exclusivamente sandbox.
- Consumo de IA, chamadas e distribuição por etapa quando registrada.
- Monitoramento local, snapshots e backups somente consultivos.
- Três configurações com validação e auditoria: retenção do radar, máximo diário da
  automação e idade máxima de conteúdo.
- Histórico administrativo.
- Modo operacional autenticado e auditado: manual, assistido ou autônomo controlado.
- Prévia privada autenticada aberta diretamente no navegador.
- Revisão semântica separada de aprovação, com resultado, vínculo e atualidade.

## Limitações deliberadas

- Não há terminal, shell genérico, publicação real, aprovação automática, restauração
  sobre banco ativo ou conexão remota com a VPS.
- A aprovação humana continua pelos comandos editoriais existentes.
- A interface não transforma tokens em dinheiro.
- O catálogo de publicações é somente leitura nesta versão.
- O modo autônomo funciona somente com `autonomousSimulationOnly` e a trava explícita
  `sandboxPublicationEnabled` da raiz isolada.
- O painel não deve ser usado para operar duas instâncias de produção sobre o mesmo
  estado editorial.
- O processo administrativo deve ser encerrado antes de backup/restauração que copie
  o banco administrativo.

## Testes de interface

`playwright-core` é usado sem baixar navegador adicional e aponta para Chrome/Edge já
instalado. No CI sem navegador, o teste visual é ignorado; os testes HTTP e de
segurança continuam obrigatórios.

Para regenerar capturas locais:

```bash
PULSO_CAPTURE_ADMIN_SCREENSHOTS=1 node --test tests/admin/ui.test.mjs
```

No PowerShell:

```powershell
$env:PULSO_CAPTURE_ADMIN_SCREENSHOTS='1'
node --test tests/admin/ui.test.mjs
Remove-Item Env:PULSO_CAPTURE_ADMIN_SCREENSHOTS
```

As capturas usam fixtures sintéticas claramente identificadas e ficam em
`reports/evidence/latest/admin-center/`.
