# Excel SMS Flux para administradores

## Escopo final

Conforme a simplificação solicitada pelo cliente: somente uma tela no JRC Conversas para o administrador selecionar o período e baixar o Excel. Sem dashboard, gráficos, PDF, CSV, atualização automática, permissões individuais ou tela de configuração de integração.

Base exclusiva: commit `a26a9ffad2f84a14dcd3169fc68e7f6e7c5a2842`, código da imagem de produção `sha256:a559fed314959ff74d5a41cd702d4d4b27ffba733497798b32e6b035bd9044fe`. Não incorpora a candidata 942c….

## Uso

1. Entrar como administrador da conta do cliente e abrir **Relatório SMS Flux** no menu.
2. Selecionar as datas inicial e final, inclusivas, pelo horário de Brasília. A caixa SMS_2 é selecionada automaticamente quando existente. Se a conta possui várias caixas Flux, escolher a desejada.
3. Opcionalmente informar o número remetente confirmado no manual para preencher De nos enviados e Para nos recebidos. O canal Flux não mantém esse número em phone_number; o módulo não o inventa. Campo vazio produz células vazias. Esse dado serve apenas ao arquivo e não altera o envio.
4. Clicar **Baixar Excel**.

O arquivo contém abas **Enviado** e **Recebido**, com Data de Envio, De, Para, Mensagem (com espaço final, como no modelo) e Status. Datas ISO com offset America/Sao_Paulo, telefones como texto, Segoe UI 11, cabeçalho em negrito, larguras 30/21/21/85/39, filtros e primeira linha congelada.

Inclui todos os registros de tipos 0/1 da caixa escolhida, inclusive notas privadas desses tipos e cópias técnicas, conforme decisão expressa do cliente. Textos iguais com IDs diferentes permanecem. São registros do JRC; não se presume que sejam envios físicos faturáveis independentes.

## Segurança e dados

Somente administradores da própria conta podem obter metadados e exportar. A autorização é reaplicada em cada lote no backend. Agentes e bots não recebem acesso. Administradores de outra conta não podem consultar a conta nem selecionar uma caixa dela. Caixas Twilio são recusadas.

A API nativa usa a autenticação existente do JRC:
- GET `/api/v1/accounts/:account_id/sms_flux_reports`: conta e caixas Flux.
- GET `/api/v1/accounts/:account_id/sms_flux_reports/export`: lote, com inbox_id, start_date, end_date, after_id e snapshot_id.

A consulta usa a conexão Rails existente, restringe mensagens e conversas por conta e caixa, valida a conta do contato e não altera registros. Sem banco remoto adicional, credenciais novas, migrações, schema ou escrita de configuração.

A exportação usa lotes de 500 por cursor de ID e ordena o arquivo por data e ID. Não se limita à página visível. O cursor exclui novas mensagens após o início, mas os status podem mudar entre lotes; não é um snapshot transacional de todos os status.

Entrada e saída são tipos 0/1. Recebido sempre aparece como Recebido. Saída 0: Sem confirmação de entrega; 3: Falha registrada; enums verificados 1/2: Entrega confirmada no JRC / Leitura registrada no JRC. Não é verificação independente da operadora.

XLSX usa células de texto, inclusive mensagens que começam com =, +, - ou @, sem execução de fórmula. Preserva texto literal OOXML e conteúdo integral. Mensagem acima de 32767 caracteres impede a geração com erro explícito, por ser limite físico da célula Excel, sem arquivo truncado. Períodos muito grandes dependem da memória do navegador.

Nenhum conteúdo do Excel real anexado foi colocado no repositório. Os testes usam registros sintéticos em ambiente isolado. Os totais reais de 136 enviados e 13 recebidos no período 01–09/12/2026 somente poderão ser comparados quando houver conexão autorizada com a origem.

## Validação e disponibilização

Specs de request verificam autenticação, bloqueio de agentes, isolamento entre contas, rejeição de Twilio, datas de Brasília, inclusão de notas/cópias e exportação de mais de um lote sem escrita no histórico. Specs frontend verificam coleta integral, falhas sem arquivo parcial, troca de conta e leitura do XLSX com tipos e texto preservados.

Não houve deploy, publicação de imagem nem alteração em produção. O módulo requer futura imagem contendo esta branch; a imagem a559… atual não contém essa tela. Publicação e deploy dependem de autorização.
