# SMS Flux — relatórios nativos no HS Prevent

## Base e escopo

Implementação derivada exclusivamente do commit `a26a9ffad2f84a14dcd3169fc68e7f6e7c5a2842`, código da imagem de produção `sha256:a559fed314959ff74d5a41cd702d4d4b27ffba733497798b32e6b035bd9044fe`. Não incorpora a candidata `942c…` de ocultação de caixas/mensagens.

O cliente confirmou que o módulo deve ficar dentro do JRC Conversas, não em outro sistema. Por isso o backend consulta o PostgreSQL da aplicação, pela conexão Rails existente. Não há conexão remota adicional, token de operadora, banco exposto, sincronização de mensagens ou serviço Docker de origem separado. A própria API HTTPS autenticada descrita abaixo fornece o contrato compatível para uma eventual integração externa.

Não houve deploy, migração, alteração de schema ou publicação de imagem. As consultas não atualizam mensagens, contatos ou conversas. Salvar configurações grava somente a chave `sms_flux_reports` em `accounts.custom_attributes`, sob bloqueio da conta. O endpoint normal de edição de conta não permite modificar essa chave.

## Arquitetura encontrada e extensão

- Rails 7.1, Ruby 3.4.4, PostgreSQL e ActiveRecord; autenticação Devise/Devise Token Auth e tokens API existentes.
- Isolamento por `Current.account`, associação do usuário à conta, papel administrador e associação às caixas. Nenhum Account ID é fixado no código.
- Vue 3 com Composition API, Vue Router, i18n e componentes/Tailwind existentes. Chart.js já fazia parte do projeto.
- A leitura fica em `Sms::Reporting::Query`; metadados, configuração e API em `Api::V1::Accounts::SmsFluxReportsController`.
- Menu SMS Flux com visão geral, histórico, relatórios e configurações. Filtros são compartilhados entre os indicadores, gráficos, tabela e download. A empresa é a conta selecionada no seletor normal do JRC.
- ExcelJS e pdfmake são carregados sob demanda para os downloads. Nenhuma biblioteca de exportação é carregada no widget/SDK deliberadamente. `postcss-import` é declarado diretamente porque o PostCSS existente o exige.
- Busca, ordenação e paginação de 50 mensagens acontecem no servidor. Exportação usa cursor por ID em lotes de 500, sem limite à página atual, sem eliminar textos repetidos com IDs diferentes. O arquivo é ordenado por instante de criação e ID.
- Atualização padrão de 30 segundos, configurável por caixa entre 30 e 3600; sem solicitações simultâneas da tela. A atualização automática pausa com a aba oculta e durante downloads. Cache do backend por 25 segundos inclui conta, caixas autorizadas, configurações e filtros.

## Contrato de dados confirmado pelo cliente

O Excel e o PDF anexados são referências, não uma base fixa da aplicação. O cliente escolheu reproduzir **todos os registros de tipo 0/1 da SMS_2**, como a consulta do manual. Portanto:

- `message_type=0`: recebido; `message_type=1`: registro de saída.
- Notas privadas desses tipos e cópias técnicas do encaminhamento por horário também entram, se presentes na caixa, conforme a decisão expressa do cliente. Atividades e templates de outros tipos não entram.
- O total representa registros do JRC, **não** envios faturáveis independentes ou prova de dois envios físicos. Não há exclusão de cópias técnicas baseada em conteúdo.
- Mensagens/conversas devem pertencer à mesma conta e caixa; contatos são vinculados com LEFT JOIN por ID e conta. Telefone ausente fica vazio, sem invenção.
- As datas são armazenadas em UTC; limites de dias e apresentação usam `America/Sao_Paulo`, inclusive regras históricas do fuso, sem deslocamento fixo de três horas. A data final é inclusiva.
- A origem fixa é o número informado na configuração da caixa, confirmado pelo Super Admin. Não se presume que o número técnico de `Channel::Sms` seja um remetente real.
- Status recebido é sempre “Recebido”. Saída com status 0 é “Sem confirmação de entrega”; 3 é “Falha registrada”. Os enums verificados no código do JRC são 1=delivered e 2=read, apresentados como confirmação **registrada no JRC**, sem afirmar uma verificação independente na operadora.
- Um período sem envios tem percentual de falhas indefinido (`null`, mostrado como traço), não uma taxa artificialmente saudável.

## API autenticada

Base: `/api/v1/accounts/:account_id/sms_flux_reports`.

| Método/caminho | Uso |
|---|---|
| GET base | Empresa, integrações/caixas autorizadas, capacidade de configuração, URL da API e conexão atual |
| PATCH base | Configuração de uma caixa Flux; somente Super Admin |
| GET base/messages | Página, total, indicadores, séries por hora/dia e status |
| GET base/export | Próximo lote autorizado para exportação, `snapshot_id`, `next_id` e `complete` |

Filtros: `start_date`, `end_date` (ISO date), `inbox_id`, `direction` (`incoming`/`outgoing`), `status` (`received`/`pending`/`delivered`/`read`/`failed`), `from`, `to`, `content`, `page`, `sort` (`date`/`status`/`direction`/`characters`), `order` (`asc`/`desc`). Cursor de exportação: `after_id` e `snapshot_id` retornados pela API.

Usa a sessão autenticada existente. Para consumidores externos, o mecanismo `api_access_token` já suportado pelo JRC continua sujeito à configuração de API da conta. Nenhum token é criado, salvo na configuração de relatórios, retornado no JSON ou registrado deliberadamente pelo módulo. O frontend não solicita credenciais PostgreSQL.

## Permissões e configuração

Administradores podem consultar/exportar caixas Flux de sua própria conta. Agentes precisam de duas condições simultâneas: associação à caixa e ID explicitamente autorizado pelo Super Admin nas configurações. Bots não podem usar este módulo. A API reaplica a autorização em cada página/lote; ocultar o menu não é a proteção de segurança.

No Super Admin, abrir a empresa e clicar em SMS Flux. A rota dedicada usa a sessão Super Admin e não exige associação artificial do administrador global à empresa. Um Super Admin autenticado configura cada caixa existente: nome da integração, remetente confirmado, intervalo, ativação e usuários autorizados selecionados pelo nome. Conta/empresa e Inbox ID são derivados dos registros reais, sem IDs hardcoded. A API administrativa fica em /super_admin/api/accounts/:account_id/sms_flux_reports e reaproveita as mesmas consultas e validações, protegida exclusivamente pela sessão Super Admin; o token de um administrador comum não libera essa rota. Há suporte a múltiplas caixas Flux por conta. Não são criadas caixas nem alterados canais de envio.

No modo nativo, URL e comunicação correspondem à própria API. Não existem campos de URL remota/token porque o cliente escolheu usar o próprio JRC. O botão de atualização verifica a API e mostra online/offline e horário da última resposta. As credenciais Flux de envio existentes, sua criptografia e callbacks permanecem intactos.

## Formatos

Excel: abas `Enviado` e `Recebido`; cabeçalhos exatos `Data de Envio`, `De`, `Para`, `Mensagem ` (inclui o espaço final do modelo), `Status`. Fontes Segoe UI 11; cabeçalho em negrito; larguras 30/21/21/85/39; texto, quebra de linha, primeira linha congelada e filtro por aba. Datas no formato ISO com offset de Brasília, como no arquivo de exemplo. Telefones são strings tipadas; conteúdo não vira fórmula. Literal OOXML `_xHHHH_` é escapado para não corromper o texto. Mensagem acima do limite físico de 32767 caracteres da célula gera erro explícito, orientando CSV/PDF, sem truncamento silencioso.

CSV: UTF-8 com BOM, separador ponto e vírgula, aspas e quebras de linha preservadas. Valores que poderiam executar fórmulas recebem apóstrofo de proteção. CSV não define tipos de coluna; ao importar no Excel, escolher texto para telefones. O XLSX é a opção para preservar tipos automaticamente.

PDF: período, empresa, indicadores recalculados dos registros exportados, gráficos recalculados dos mesmos registros, detalhamento integral, paginação e fontes incorporadas. Valores e gráficos não usam os totais da página de 50 itens.

## Instalação futura — não executada

O módulo exige uma nova imagem contendo esta branch. Não está presente na imagem de produção a559… nem deve ser confundido com a candidata 942c…. Publicar/construir uma release e realizar deploy somente após as autorizações correspondentes.

Não são necessárias novas credenciais de ambiente. `docker/sms-flux-reports.env.example` explica os parâmetros existentes. O Compose complementar é um override opcional de referências de imagem; ele não adiciona banco/serviço, não muda rede, volumes ou segredos e não substitui o Compose de produção. Manter `env_file: .env` na definição compartilhada original.

Após eventual atualização autorizada: entrar no JRC, abrir SMS Flux, confirmar empresa/caixa/remetente, selecionar o período, clicar Aplicar e baixar em Relatórios. Para outra empresa, trocar a conta pelo seletor normal da aplicação; não alterar IDs na URL para tentar consultar outra conta.

## Validação e limites

Executar os specs de request de `sms_flux_reports_spec.rb`, os specs frontend do módulo e o workflow isolado de validação. A comparação de 136 enviados + 13 recebidos = 149 do Excel de 01–09/12/2026 só pode ser confirmada contra o banco real com acesso autorizado; não há esses números fixos no produto.

Os testes visuais locais usam somente dados fictícios em memória, sem conexão com produção e sem envio SMS. Exportações são montadas no navegador: períodos muito grandes dependem da memória disponível no dispositivo. Não há truncamento programado nem um limite à página atual.

O cursor impede a inclusão contínua de mensagens criadas depois do início do download, mas os estados das mensagens podem mudar durante a coleta dos lotes. Não se promete um snapshot transacional multirrequisição de todos os status. O PDF calcula seus indicadores dos registros efetivamente coletados.

As novas mensagens têm fonte inglesa e tradução pt_BR isolada deste módulo para cumprir os nomes de menus e a interface em português pedidos pelo cliente; os relatórios seguem os cabeçalhos/status em português do modelo. Nenhum histórico foi movido, excluído ou regravado.
