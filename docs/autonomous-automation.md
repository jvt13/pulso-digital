# Automação Editorial Autônoma Controlada

## Garantias desta versão

A versão 1.9.0-rc.1 prepara autorização real temporária, mas mantém o fluxo completo
homologado somente em raiz temporária isolada. A
configuração real mantém:

- `automation.ai.enabled: false`;
- `editorial.publicationPolicy.mode: "manual"`;
- `editorial.publicationPolicy.autonomousSimulationOnly: true`;
- `automation.sandboxPublicationEnabled: false`.

A flag `--sandbox-publication` só funciona quando a configuração da própria raiz
isolada habilita `sandboxPublicationEnabled`. Ela não autoriza publicação no projeto
real. Nenhuma chamada real de IA é feita nos testes.

## Fluxo

O orquestrador existente executa:

1. seleção de pauta com diversidade e cobertura recente;
2. pesquisa e evidências;
3. redação com transporte simulado;
4. validação estrutural;
5. revisão semântica simulada independente;
6. verificação determinística;
7. ilustração local e manifesto de direitos;
8. importação editorial;
9. validação do motor editorial;
10. decisão de risco e elegibilidade;
11. autorização automatizada vinculada a hashes em sandbox;
12. publicação transacional e verificação de home, categoria, RSS, sitemap,
    canonical e assets.

## Recuperação

| Classe | Tratamento |
| --- | --- |
| Evidência insuficiente | Retorna à pesquisa dentro do limite de tentativas |
| Revisão reprovada | Retorna à redação com histórico, sem loop infinito |
| HTTP 400 | Bloqueia; a mesma requisição não é repetida |
| HTTP 429 | Reagenda respeitando `Retry-After` e backoff |
| HTTP 503 | Reagenda com backoff exponencial e jitter |
| TIMEOUT | Reagenda de forma conservadora |
| Resposta truncada | Repete a redação dentro do limite |
| Credencial inválida | Suspende o provedor; exige confirmação humana |
| Cota esgotada | Suspende o provedor; não presume renovação |
| Direitos de imagem pendentes | Bloqueia publicação |
| Risco médio/alto | Exige aprovação humana |

O painel permite reenfileirar jobs apenas como reprocessamento sandbox. A confirmação
de provedor apenas rearma o estado local depois de verificação externa e não faz
chamada de rede.

## Homologação real supervisionada

`homologation.realExecutionEnabled` e `homologation.executionBridgeEnabled` permanecem
`false` na fase A. O painel mostra os provedores, cotas desconhecidas e os limites,
mas não inicia chamadas.

Quando a fase B for explicitamente autorizada, uma autorização temporária deverá
fixar:

- provedor e modelos exatos;
- uma pauta;
- duas chamadas de redação e duas de revisão, no máximo;
- 20.000 tokens contabilizados;
- prazo de até 30 minutos;
- pesquisa externa, IA e publicação isolada como permissões separadas;
- publicação pública, automação contínua e fallback pago como `false`.

A criação da autorização não executa o pipeline. Execução, interrupção e revogação
continuam controles separados.

## Homologação no Windows

Na raiz do projeto:

```powershell
Set-Location D:\Projetos\Web\pulso-digital
$env:PULSO_CAPTURE_PD0075_EVIDENCE='1'
node --test --test-name-pattern="autonomous-controlled" tests/automation/automation.test.mjs
Remove-Item Env:PULSO_CAPTURE_PD0075_EVIDENCE
```

A evidência é gravada em
`reports/evidence/latest/pd0075-autonomous/sandbox-timeline.json`. O teste cria e
remove sua própria raiz temporária; o banco operacional e o banco administrativo reais
não são modificados.

Para regenerar as capturas administrativas:

```powershell
$env:PULSO_CAPTURE_ADMIN_SCREENSHOTS='1'
node --test tests/admin/ui.test.mjs
Remove-Item Env:PULSO_CAPTURE_ADMIN_SCREENSHOTS
```

## Ativação futura

Antes de qualquer ativação real, o operador deverá confirmar por escrito:

- modelo, conta, faturamento, cota gratuita e limites vigentes dos provedores;
- chave operacional e cópia externa autenticada;
- ausência de risco de cobrança adicional;
- revisão factual do catálogo existente;
- direitos de imagens;
- limites editoriais e responsável humano pelo incidente.

Ativação real não faz parte desta implementação.
