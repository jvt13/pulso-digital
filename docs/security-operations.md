# Segurança, estabilidade e recuperação operacional

Este runbook complementa a implantação Linux. Ele produz diagnóstico, reconciliação e
backups verificáveis. O agente não executa comandos na VPS; toda alteração real é
manual, revisada e confirmada pelo operador.

## Diagnóstico somente leitura

Execute primeiro em uma sessão administrativa autorizada:

```bash
sudo bash /opt/pulso-digital/current/deploy/scripts/01-audit-production-security.sh
sudo bash /opt/pulso-digital/current/deploy/scripts/02-monitor-production.sh
sudo bash /opt/pulso-digital/current/deploy/scripts/03-plan-administrative-install.sh PACOTE
```

O relatório privado do diagnóstico pode conter endereços locais, unidades e regras de
firewall. Não copie essa saída para o Git, portal, relatório público ou GitHub.

O primeiro script verifica usuário/grupo, permissões, links, arquivos privados, portas,
serviços, firewall, SSH efetivo, Nginx, systemd, certificados, agendamentos, recursos,
SQLCipher, automação e monitoramento. Ele não altera configurações nem imprime valores
do arquivo de ambiente.

## Invariantes de permissão

- `/etc/pulso-digital/pulso.env`: `root:pulso-digital`, modo `0640` ou mais restrito.
- `/var/lib/pulso-digital`: usuário de serviço, sem leitura para outros usuários.
- Banco, marcador, recibo, snapshots e backups: `0600`.
- Diretórios privados persistentes: `0700`/`0750`, sem `0777`.
- `/var/www/pulso-digital`: usuário de serviço e grupo web; diretórios sem escrita para
  outros e arquivos sem execução.
- `/opt/pulso-digital/current`: código pertence a root; somente `content/`, `public/` e
  o catálogo público intencional são mutáveis pelo serviço.

Conteúdo gravável pelo serviço não pode ser importado como módulo, configuração de
root ou script executado durante atualizações. O fluxo de release lê dados desses
diretórios, mas não executa JavaScript, shell ou binários provenientes deles. Links
simbólicos em snapshots, backups e inventários são recusados.

## Firewall: plano, não ativação

A matriz abaixo separa fatos observados de itens ainda dependentes do operador.

| Classe | Porta | Estado |
| --- | ---: | --- |
| SSH administrativo | 22/tcp | Público restrito; manter sessão de recuperação. |
| HTTP/HTTPS | 80/443 | Necessários ao portal e à validação HTTP-01. |
| Aplicações em loopback | inventário privado | Não expor se o proxy já atende. |
| Serviços legados | inventário privado | Finalidade, exposição e clientes precisam ser confirmados. |
| Banco compartilhado | porta local no inventário privado | Não expor externamente após validar clientes. |

O UFW permanece inativo nesta etapa. Nenhuma regra será aplicada sem janela e
confirmação. Em uma tarefa futura, a sequência deverá ser:

1. Inventariar donos, clientes, IPv4, IPv6 e health checks de cada porta.
2. Validar acesso ao console de recuperação do provedor.
3. Abrir uma segunda sessão SSH antes de qualquer mudança.
4. Definir políticas de entrada e saída separadamente para IPv4 e IPv6.
5. Permitir SSH, HTTP e HTTPS antes de habilitar bloqueio de entrada.
6. Manter aplicações que precisam de acesso público somente após confirmação.
7. Aplicar durante janela autorizada e testar todos os serviços existentes.
8. Em falha, restaurar a política anterior pelo console, sem reiniciar a VPS.

Exemplo conceitual, não executado:

```text
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw status verbose
```

Cloudflare não substitui firewall na origem. Acesso direto ao IPv4 da VPS continua
possível enquanto a rede não for restringida com uma estratégia compatível com os
outros serviços.

## SSH

O diagnóstico consulta somente parâmetros efetivos, sem exibir chaves ou credenciais.
Qualquer endurecimento deve ser uma tarefa separada:

- manter uma sessão SSH aberta durante o teste;
- validar primeiro uma nova sessão com chave autorizada;
- não desabilitar autenticação por senha sem confirmar recuperação;
- não alterar porta, firewall e configuração SSH no mesmo passo;
- validar IPv4 e IPv6 antes de encerrar a sessão antiga.

## Systemd

A unidade versionada usa:

- usuário sem privilégios e `NoNewPrivileges=true`;
- `ProtectSystem=strict`, `ProtectHome=true` e escrita somente nos caminhos declarados;
- `MemoryMax=512M`, `MemorySwapMax=0`, `CPUWeight=50`, `IOWeight=50` e `Nice=10`;
- `TasksMax=64`, encerramento por `SIGTERM` e logs no journal;
- limites de reinício em `[Unit]`;
- serviço sem início ou habilitação automática.

`MemoryMax=512M` e `CPUWeight=50` são limites iniciais, não medições de capacidade.
Antes de habilitar produção contínua, processar fixtures sintéticas com geração de
imagem e registrar RSS de pico, CPU, duração e falhas. Se houver OOM, não remover o
limite sem medir a causa e obter autorização.

## Nginx e TLS

O vhost exclusivo mantém ACME, redirecionamentos, bloqueio de dotfiles e extensões
privadas antes do cache. HTML, RSS e sitemap não usam cache longo. Assets que mantêm o
mesmo nome usam `max-age=3600, must-revalidate`, permitindo correção em até uma hora
sem depender de renomeação.

`server_tokens off`, `client_max_body_size 1m` e cabeçalhos básicos reduzem exposição
sem alterar o layout. HSTS global permanece fora do escopo.

O hook de Certbot executa `nginx -t`, registra falhas no journal, só recarrega após
validação e registra o resultado. A renovação simulada continua sendo a validação
obrigatória; nenhum certificado deve ser reemitido sem necessidade.

## Reconciliação controlada

O script `94-reconcile-production.sh` compara unidade systemd, vhost Nginx e hook de
renovação. O padrão é dry-run. A aplicação exige `RECONCILIAR`, cria backup privado
das configurações anteriores, valida todos os arquivos e restaura o conjunto em caso
de falha.

```bash
sudo bash /opt/pulso-digital/current/deploy/scripts/94-reconcile-production.sh --dry-run
sudo bash /opt/pulso-digital/current/deploy/scripts/94-reconcile-production.sh --confirm
```

O script não inicia nem habilita o PulsoBit, não altera firewall ou SSH e não reinicia
Nginx, PM2 ou PostgreSQL. A opção `--certbot-dry-run` pode ser adicionada somente após
revisão, pois executa o fluxo de renovação simulada.

## Backups operacionais

O checkpoint SQLCipher continua sendo o mecanismo consistente de snapshot. O script
`98-operational-backup.sh` cria um checkpoint novo e empacota banco, marcador, recibo,
snapshot, assets privados e manifesto em um arquivo AES-256-GCM autenticado.

```bash
sudo bash /opt/pulso-digital/current/deploy/scripts/98-operational-backup.sh --create
sudo bash /opt/pulso-digital/current/deploy/scripts/98-operational-backup.sh --list
sudo bash /opt/pulso-digital/current/deploy/scripts/98-operational-backup.sh --retention
sudo bash /opt/pulso-digital/current/deploy/scripts/98-operational-backup.sh \
  --verify /var/lib/pulso-digital/backups/ARQUIVO.pulsobackup
```

A verificação restaura em diretório temporário isolado, autentica o pacote, compara
hashes, abre o SQLCipher, valida o snapshot e remove o diretório temporário ao final.
Uma restauração para inspeção exige `--restore` e `--target` sob
`/var/lib/pulso-digital/restore-tests`; a base ativa nunca é sobrescrita.

Política inicial não destrutiva:

- 7 referências diárias;
- 4 semanais;
- 6 mensais;
- sempre preservar o backup mais recente;
- nenhuma exclusão automática.

Snapshots e backups na mesma VPS não protegem contra perda do servidor. Depois de
verificar o pacote, o operador deve baixá-lo manualmente por SFTP/MobaXterm para mídia
separada e manter a chave operacional em outro local protegido. Nunca envie banco,
backup, snapshots ou chave ao GitHub.

Somente depois de confirmar a cópia externa, altere no arquivo protegido:

```text
PULSO_OFFSITE_BACKUP_CONFIRMED=true
```

O monitoramento voltará a avisar se essa confirmação estiver ausente ou falsa.

## Credenciais

Os scripts não passam `PULSO_STORAGE_KEY`, Groq ou Gemini como argumentos de processo.
O arquivo protegido é lido dentro do processo do usuário de serviço. O arquivo deve
pertencer a root, ter grupo de serviço e não ser gravável pelo serviço.

Não exibir `.env`, `systemctl show-environment`, `/proc/*/environ`, `ps e` ou saída de
debug que possa revelar valores. Logs, relatórios e artefatos públicos nunca contêm
chaves. A rotação exige tarefa própria e backup da chave anterior.

## Monitoramento

`02-monitor-production.sh` é leve e somente leitura. Ele informa disco, memória, swap,
crescimento do banco e snapshots, idade do backup, automação, jobs, certificado e
estado do serviço. O padrão de alerta é JSON, adequado a cron/systemd timer externo.

Limites iniciais:

- disco crítico abaixo de 1 GiB livre, aviso abaixo de 5 GiB;
- banco acima de 256 MiB em aviso;
- snapshots acima de 1 GiB em aviso;
- backup com mais de 36 horas em condição crítica;
- certificado em aviso com 30 dias e crítico com 14 dias.

Esses valores são estimativas conservadoras. Substitua-os apenas após medição.

## Instalações administrativas

O `needrestart` pode reiniciar serviços depois do APT, mesmo quando `apt-get -s` não
mostra essa ação. Antes da janela:

1. Execute `03-plan-administrative-install.sh` para inventariar o pacote, hooks e
   serviços afetados.
2. Registre o estado dos processos PM2, portas e health checks.
3. Mantenha console de recuperação e sessão SSH paralela.
4. Use `NEEDRESTART_MODE=l` durante a transação para listar serviços sem reiniciá-los;
   hooks de terceiros ainda precisam ser revisados.
5. Compare imediatamente PM2, portas, logs e health checks.
6. Em divergência, recupere os serviços pelo procedimento do projeto proprietário.

O modo `l` é temporário. Não desabilite permanentemente atualizações ou mecanismos de
segurança do sistema.
