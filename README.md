# DataLens

API para análise quantitativa e de qualidade de dados em arquivos CSV e Excel (.xlsx).

## Executar localmente

O ambiente foi validado com Python 3.14. Crie um ambiente virtual, instale as dependências e inicie a API:

```sh
python3 -m venv .env
.env/bin/python -m pip install -r requirements.txt
.env/bin/python -m uvicorn app.main:app --reload
```

A documentação interativa fica em http://127.0.0.1:8000/docs e o contrato OpenAPI em http://127.0.0.1:8000/openapi.json.

Para executar os testes:

```sh
.env/bin/python -m pytest -q
```

## Endpoints

- `GET /health`: retorna `{"status": "ok"}`.
- `POST /imports/preview?limit=20`: recebe um arquivo e retorna uma prévia de até 100 linhas, colunas, tipos reconhecidos, abas e avisos de importação.
- `POST /analyses`: recebe o arquivo e retorna seu nome, a análise e os metadados de importação.

Os dois endpoints de upload recebem o campo multipart `file` e, opcionalmente, o campo `options` como uma string JSON. Sem `options`, o envio de CSV da primeira versão continua funcionando:

```sh
curl -F 'file=@data/funcionarios.csv' http://127.0.0.1:8000/analyses
```

São aceitos arquivos `.csv` e `.xlsx` de até 5 MiB (5.242.880 bytes). Por padrão, CSV usa UTF-8 com ou sem BOM, vírgula como separador, ponto decimal e a primeira linha como cabeçalho. Excel usa a primeira aba. A análise exige pelo menos um registro.

A resposta contém `filename` e `analysis`. A análise inclui `total_registros`, `total_colunas`, `nulos_por_coluna`, `duplicados` e `estatisticas` por coluna numérica. As estatísticas são `count`, `mean`, `std`, `min`, `25%`, `50%`, `75%` e `max`. Valores indefinidos ou não finitos são retornados como `null`; quando não há colunas numéricas, `estatisticas` é um objeto vazio.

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
| 422 | `invalid_request` | Arquivo ausente, limite de prévia inválido ou campos inválidos. |
| 404 | `not_found` | Rota inexistente. |
| 405 | `method_not_allowed` | Método HTTP não permitido na rota. |

O campo `detail` continua sendo uma string para os erros de análise. Erros de validação de entrada, que antes usavam a lista padrão do FastAPI, agora seguem o mesmo formato com `detail` e `code`.

O limite atual é aplicado na leitura do arquivo já recebido pelo servidor. Limites do corpo HTTP, concorrência e tempo de processamento fazem parte da etapa de preparação para acesso público.
