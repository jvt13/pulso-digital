# Validação de Provedores Reais

**Consulta pública:** 2026-11-30
**Escopo:** preparação da fase A; nenhuma credencial foi testada e nenhuma chamada de
IA foi realizada.

## Groq

Fontes oficiais:

- modelos: https://console.groq.com/docs/models
- limites: https://console.groq.com/docs/rate-limits
- erros e códigos HTTP: https://console.groq.com/docs/errors
- termos: https://groq.com/terms-of-use
- privacidade: https://groq.com/privacy-policy

O modelo `openai/gpt-oss-120b` está listado na documentação pública. A página de
limites publica, para o plano gratuito desse modelo:

- 30 RPM;
- 1.000 RPD;
- 8.000 TPM;
- 200.000 TPD.

A tabela do plano Developer publica valores superiores: 1.000 RPM e 250.000 TPM. O
modelo também aparece com preço por token no Developer Plan. Esses são limites e
preços gerais publicados, não uma garantia do plano, saldo ou limite da conta do
operador.

O console do Groq informa que os limites efetivos aparecem nas configurações da conta
e nos cabeçalhos `x-ratelimit-*`; `retry-after` deve ser respeitado. A conta somente
será considerada gratuita após o operador confirmar o plano, o faturamento e os
limites vigentes no console.

## Google Gemini

Fontes oficiais:

- modelos: https://ai.google.dev/gemini-api/docs/models
- limites: https://ai.google.dev/gemini-api/docs/rate-limits
- preços: https://ai.google.dev/gemini-api/docs/pricing
- faturamento: https://ai.google.dev/gemini-api/docs/billing
- termos adicionais: https://ai.google.dev/gemini-api/terms
- limites ativos: https://aistudio.google.com/rate-limit
- projetos: https://aistudio.google.com/projects

`gemini-3.5-flash-lite` está listado como modelo Stable na documentação pública. A
tabela de preços identifica entrada e saída como gratuitas no Free Tier, mas o acesso
é limitado a determinados modelos e depende do projeto e do tier ativo.

Os limites são aplicados por projeto e medidos em RPM, TPM de entrada e RPD. O RPD é
renovado à meia-noite no horário do Pacífico. O valor efetivo deve ser consultado em
`AI Studio > rate-limit`; não é inferido pelo limite local de 20.000 tokens nem por
`maxMonthlySpendUsd: 0`.

Para o Free Tier, os termos oficiais informam que conteúdo enviado e respostas podem
ser usados para melhorar produtos e serviços, incluindo revisão humana. Dados
sensíveis, confidenciais ou pessoais não devem ser enviados. Os termos adicionais
consultados têm vigência em 23 de março de 2026.

## Dados que só o operador pode confirmar

- plano efetivo da conta;
- faturamento, cartão e cobranças habilitadas;
- quotas e limites atribuídos ao projeto/organização;
- validade e escopo das credenciais;
- saldo, créditos e renovação;
- região, verificação e requisitos comerciais;
- manutenção futura do modelo e do preço.

## Regra de bloqueio

O supervisor real exige simultaneamente:

- autorização explícita e temporária;
- provedor e modelo exatos da configuração;
- gratuidade, faturamento e cotas confirmados pelo operador;
- fallback pago desativado;
- limites locais iguais ou inferiores aos propostos;
- publicação pública e automação contínua continuamente desabilitadas.

Enquanto qualquer confirmação estiver ausente, a chamada é bloqueada.
