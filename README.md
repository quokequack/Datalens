# DataLens

Aplicação web e API para análise quantitativa e de qualidade de dados em arquivos CSV e Excel (.xlsx).

## Executar localmente

O ambiente foi validado com Python 3.14. Crie um ambiente virtual, instale as dependências e inicie a API:

```sh
python3 -m venv .env
.env/bin/python -m pip install -r requirements.txt
.env/bin/python -m uvicorn app.main:app --reload
```

A interface fica em http://127.0.0.1:8000/. A documentação interativa da API fica em http://127.0.0.1:8000/docs e o contrato OpenAPI em http://127.0.0.1:8000/openapi.json.

Para executar os testes:

```sh
.env/bin/python -m pytest -q
```

## Usar a interface

1. Selecione ou arraste um CSV ou Excel de até 5 MB.
2. Confira a prévia. Ajuste a aba, a linha do cabeçalho, os separadores, a codificação, o formato das datas e os tipos de coluna; atualize a prévia depois de qualquer mudança.
3. Confirme a leitura e escolha as colunas, os agrupamentos, os cálculos e os filtros. Contagens funcionam também em planilhas sem medidas numéricas.
4. Calcule para visualizar indicadores, gráficos e tabelas. Use **Editar consulta** para refazer a seleção ou **Trocar arquivo** para começar outra leitura.
5. Baixe o CSV com a tabela de resultados completa, incluindo todas as páginas, ou o JSON com os resultados, a consulta efetiva e os avisos de importação.

A prévia mostra até 20 linhas. As contagens e os avisos consideram o arquivo completo. O dashboard usa Chart.js com tooltips e gráficos responsivos; a quantidade mostrada é indicada no próprio gráfico e todos os grupos continuam disponíveis na tabela e nos downloads. As tabelas de resultados têm páginas de 50 linhas.

O painel de resultados apresenta:

- **Comparação:** barras por categoria ou linhas por período, usando a medida escolhida. Sem agrupamento, o painel mostra valores preenchidos e ausentes por coluna.
- **Participação:** gráfico de rosca pela quantidade de registros dos grupos, com a mesma base de percentuais da consulta. Os cinco maiores grupos aparecem individualmente e os demais são somados em **Outros**. Sem agrupamento, a rosca mostra o preenchimento de todas as células selecionadas.
- **Preenchimento das colunas:** barras empilhadas para os valores preenchidos e ausentes nas primeiras 12 colunas; a tabela de qualidade mantém todas as colunas.

Os tooltips usam os valores originais, inclusive inteiros grandes. Os gráficos incluem nomes acessíveis e alternativas textuais, e respeitam a preferência por movimento reduzido. Trocar de consulta destrói os gráficos anteriores antes de criar os novos.

O CSV usa UTF-8 com BOM, ponto e vírgula entre colunas e vírgula decimal. Textos que poderiam ser executados como fórmulas ao abrir a planilha recebem um prefixo de texto literal na exportação; o JSON mantém os valores originais. Inteiros grandes são preservados na leitura da resposta e nos downloads.

Mudanças na leitura ou na consulta invalidam os resultados anteriores e desabilitam seus downloads até um novo cálculo. O arquivo fica em memória na aba durante a consulta e é reenviado para processamento quando necessário. A interface não usa armazenamento local ou histórico de arquivos; recarregar a página limpa a consulta.

A interface é servida pelo próprio FastAPI em `/`, com arquivos em `/static`, sem compilação. O Chart.js e a fonte Epilogue estão incluídos em `app/static/vendor`, com suas licenças, e são servidos pelo projeto sem CDN. Node.js 20 ou superior é necessário para atualizar esses assets e executar as ferramentas de teste:

```sh
npm ci
npm run vendor:assets
npx playwright install chromium
npm run test:frontend
npm run test:browser
```

O teste de navegador inicia e encerra seu próprio servidor na porta 8767. Ele cobre upload, configuração, análise, downloads, erros, celular e teclado.

## Endpoints

- `GET /health`: retorna `{"status": "ok"}`.
- `POST /imports/preview?limit=20`: recebe um arquivo e retorna uma prévia de até 100 linhas, colunas, tipos reconhecidos, abas e avisos de importação.
- `POST /analyses`: recebe o arquivo, as opções de leitura e uma consulta quantitativa opcional; retorna o resumo e os resultados.

Os dois endpoints de upload recebem o campo multipart `file` e, opcionalmente, o campo `options` como uma string JSON. Sem `options`, o envio de CSV da primeira versão continua funcionando:

```sh
curl -F 'file=@data/funcionarios.csv' http://127.0.0.1:8000/analyses
```

São aceitos arquivos `.csv` e `.xlsx` de até 5 MiB (5.242.880 bytes). Por padrão, CSV usa UTF-8 com ou sem BOM, vírgula como separador, ponto decimal e a primeira linha como cabeçalho. Excel usa a primeira aba. A análise exige pelo menos um registro.

A resposta contém `filename` e `analysis`. A análise inclui `total_registros`, `total_colunas`, `nulos_por_coluna`, `preenchidos_por_coluna`, `distintos_por_coluna`, `duplicados` e `estatisticas` por coluna numérica. As estatísticas são `count`, `mean`, `std`, `min`, `25%`, `50%`, `75%`, `max`, `sum` e `median`. Contagens de preenchidos e distintos ignoram valores ausentes. Valores indefinidos ou não finitos são retornados como `null`; somas exigem pelo menos um valor preenchido. Quando não há colunas numéricas ou registros após os filtros, `estatisticas` é um objeto vazio.

## Importar e conferir a leitura

A prévia retorna `filename`, `total_registros`, `total_colunas`, `columns`, `rows`, `limit`, `truncated` e `import_info`. Cada coluna informa nome, tipo lógico, dtype do pandas e quantidade de ausências. `import_info` inclui opções efetivas, formato, abas disponíveis, aba selecionada e avisos. A análise também retorna `import_info`.

O arquivo completo é importado para reconhecer tipos e emitir avisos; `limit` restringe somente as linhas devolvidas na prévia. As opções e conversões são compartilhadas com a análise. Reenvie o arquivo e as mesmas opções para `/analyses` depois de conferir a prévia. Nenhum histórico de arquivos é criado pelo serviço.

| Opção | Padrão | Uso |
| --- | --- | --- |
| `separator` | `","` | Separador do CSV: vírgula, ponto e vírgula, tabulação (`"\t"`) ou barra vertical. |
| `encoding` | `"utf-8-sig"` | CSV: `utf-8-sig`, `utf-8`, `latin-1` ou `cp1252`. |
| `decimal` | `"."` | Separador decimal: ponto ou vírgula. |
| `thousands` | `null` | Separador de milhar: ponto, vírgula ou espaço; deve diferir do decimal. |
| `header_row` | `0` | Linha física do cabeçalho, começando em zero; `null` gera nomes para arquivos sem cabeçalho. |
| `sheet_name` | `0` | Nome ou índice da aba do Excel, começando em zero. |
| `column_types` | `{}` | Tipos por nome de coluna: `text`, `number`, `date` ou `boolean`. |
| `date_format` | `null` | Formato para conversão de datas, por exemplo `%d/%m/%Y`; sem formato explícito, use datas ISO. |

Exemplo de prévia de um CSV brasileiro com identificadores e valores monetários:

```sh
curl -F 'file=@vendas.csv' \
  --form-string 'options={"separator":";","decimal":",","thousands":".","column_types":{"codigo":"text","valor":"number"}}' \
  'http://127.0.0.1:8000/imports/preview?limit=10'
```

Exemplo de análise da aba `Vendas` de um Excel cujo cabeçalho está na segunda linha:

```sh
curl -F 'file=@vendas.xlsx' \
  --form-string 'options={"sheet_name":"Vendas","header_row":1}' \
  http://127.0.0.1:8000/analyses
```

Células vazias viram ausências. Colunas com zeros à esquerda são preservadas como texto na inferência; `column_types` permite confirmar ou alterar essa interpretação. Textos literais como `NA` são mantidos. Colunas com números e texto permanecem textuais e geram aviso, até que uma conversão seja solicitada.

Conversões explícitas que falham produzem `null` e um aviso `type_conversion`, com coluna, quantidade de falhas e até cinco exemplos. Cabeçalhos repetidos ou vazios recebem nomes únicos e avisos; use os nomes devolvidos na prévia ao configurar `column_types`. Datas ambíguas não são adivinhadas.

Fórmulas do Excel não são executadas: a importação usa os resultados salvos no arquivo. Fórmulas sem resultado salvo e células com erros viram valores ausentes e geram avisos, preservando os registros. Para obter resultados atualizados, recalcule e salve a planilha no Excel antes de enviá-la.

Uma prévia de tabela sem registros ou de aba vazia retorna os metadados com aviso `empty_data`, permitindo ajustar cabeçalho ou escolher outra aba. A análise desse conteúdo retorna `empty_file`. Arquivos sem conteúdo e CSVs sem nenhuma coluna legível são rejeitados também na prévia.

## Consultas quantitativas

Envie o campo multipart `query` como JSON em `POST /analyses`. O campo `options` continua controlando a importação. Os filtros e cálculos são aplicados depois das conversões de tipo. Sem `query`, o endpoint retorna o resumo geral e `query_result: null`.

| Campo de `query` | Uso |
| --- | --- |
| `columns` | Lista de colunas da consulta; omitir para usar todas. Filtros, grupos e métricas devem usar essas colunas. |
| `filters` | Lista de condições combinadas com AND, cada uma com `column`, `operator` e, quando necessário, `value`. |
| `group_by` | Lista de agrupamentos com `column` e, opcionalmente, `period`: `day`, `month` ou `year`. |
| `metrics` | Lista com `operation` e `column`. O padrão é `[{"operation":"row_count"}]`. |
| `include_null_groups` | `true` por padrão. Permite manter um grupo para chaves ausentes. |

Métricas disponíveis:

- `row_count`: quantidade de registros; omita `column`.
- `count`: quantidade de valores preenchidos na coluna.
- `distinct_count`: quantidade de valores distintos preenchidos na coluna.
- `sum`, `mean`, `median`, `min` e `max`: operações sobre colunas numéricas. Colunas textuais e booleanas permitem contagens; selecione `number` na importação quando a coluna representar uma medida.

Exemplo de vendas por mês, com contagem, soma e média:

```sh
curl -F 'file=@vendas.csv' \
  --form-string 'options={"separator":";","decimal":",","thousands":".","column_types":{"data":"date","valor":"number"},"date_format":"%d/%m/%Y"}' \
  --form-string 'query={"group_by":[{"column":"data","period":"month"}],"metrics":[{"operation":"row_count"},{"operation":"sum","column":"valor"},{"operation":"mean","column":"valor"}]}' \
  http://127.0.0.1:8000/analyses
```

Exemplo de quantidade e percentual de funcionários por setor:

```sh
curl -F 'file=@funcionarios.csv' \
  --form-string 'query={"group_by":[{"column":"setor"}]}' \
  http://127.0.0.1:8000/analyses
```

Filtros aceitos: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `not_in`, `contains`, `is_null` e `not_null`. Exemplos:

```json
{
  "filters": [
    {"column": "setor", "operator": "eq", "value": "Vendas"},
    {"column": "salario", "operator": "gte", "value": 3000}
  ],
  "metrics": [
    {"operation": "row_count"},
    {"operation": "median", "column": "salario"}
  ]
}
```

Valores dos filtros devem respeitar os tipos das colunas: números JSON para medidas, strings para texto, booleanos JSON para colunas booleanas e strings ISO para datas. `gt`, `gte`, `lt` e `lte` aceitam números e datas. `contains` busca um texto literal, diferencia maiúsculas de minúsculas e ignora expressões regulares. `in` e `not_in` exigem uma lista não vazia. `is_null` e `not_null` usam somente `column` e `operator`. Valores ausentes ficam fora das comparações, inclusive `ne` e `not_in`; nas listas, use `null` explicitamente para incluí-los em `in` ou excluí-los em `not_in`.

O resultado inclui `query_result` com a consulta efetiva, `source_rows`, `filtered_rows`, `excluded_group_rows`, `percentage_base`, métricas globais e `groups`. Cada grupo informa `keys`, `row_count`, `percentage` e suas métricas. As métricas globais e o resumo `analysis` usam todos os registros filtrados e as colunas selecionadas. `import_info` continua descrevendo a leitura do arquivo completo.

`percentage` representa a participação do grupo na quantidade de registros de `percentage_base`. Por padrão a base contém todos os registros filtrados, incluindo chaves ausentes. Chaves numéricas não finitas também são representadas no grupo `null`. Com `include_null_groups: false`, registros com qualquer chave ausente são contabilizados em `excluded_group_rows` e retirados da base dos percentuais; as métricas globais continuam considerando todos os registros filtrados.

Grupos por período exigem uma coluna já reconhecida como data na importação. As chaves são `YYYY-MM-DD`, `YYYY-MM` ou `YYYY`. Datas inválidas convertidas para ausência seguem a política de grupos nulos e são informadas nos avisos de importação. Os grupos seguem a ordem da primeira ocorrência no arquivo; períodos e combinações sem registros não geram linhas artificiais.

Filtros sem resultados retornam HTTP 200, resumo com zero registros, contagens zeradas, métricas numéricas `null` e grupos vazios. Uma coluna numérica inteiramente ausente também produz métricas `null`. Arquivos de origem sem registros continuam sendo rejeitados com `empty_file`. Colunas inexistentes, operações incompatíveis e consultas inválidas retornam `invalid_query`, inclusive quando os filtros eliminariam todos os registros.

## Erros

Os erros de requisição usam uma mensagem em `detail` e um código estável em `code`:

```json
{"detail": "O arquivo precisa ser CSV ou Excel (.xlsx).", "code": "invalid_file_type"}
```

| HTTP | Código | Situação |
| --- | --- | --- |
| 400 | `invalid_file_type` | Extensão diferente de `.csv` ou `.xlsx`. |
| 400 | `invalid_request` | Requisição malformada. |
| 413 | `file_too_large` | Arquivo acima de 5 MiB. |
| 422 | `empty_file` | Arquivo vazio ou análise de tabela sem registros. |
| 422 | `invalid_encoding` | CSV incompatível com a codificação selecionada. |
| 422 | `invalid_csv` | Estrutura de CSV que não pode ser analisada. |
| 422 | `invalid_excel` | Conteúdo inválido ou arquivo Excel corrompido. |
| 422 | `invalid_options` | JSON de opções inválido, aba inexistente ou coluna de conversão inexistente. |
| 422 | `invalid_query` | Consulta inválida, coluna inexistente ou operação incompatível com os tipos importados. |
| 422 | `invalid_request` | Arquivo ausente, limite de prévia inválido ou campos inválidos. |
| 404 | `not_found` | Rota inexistente. |
| 405 | `method_not_allowed` | Método HTTP não permitido na rota. |

O campo `detail` continua sendo uma string para os erros de análise. Erros de validação de entrada, que antes usavam a lista padrão do FastAPI, agora seguem o mesmo formato com `detail` e `code`.

O limite atual é aplicado na leitura do arquivo já recebido pelo servidor. Limites do corpo HTTP, concorrência e tempo de processamento fazem parte da etapa de preparação para acesso público.
