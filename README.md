# Leitor de Patrimônio

Aplicativo web (PWA) para ler plaquetas de patrimônio com a câmera do celular e registrar a movimentação do bem por e-mail.

## Como funciona

1. O usuário aponta a câmera para a plaqueta. O app lê o código de barras (ou o número escrito, pelo botão **Ler número escrito**).
2. A tela mostra o **número da plaqueta** e o **nome do patrimônio**, buscados no acervo carregado.
3. O usuário preenche a **UL DESTINO** (ex.: `sala 504`, `ambiente 302`).
4. Ao tocar em **ENVIAR**, são enviados dois e-mails iguais: um para o responsável e outro para o próprio usuário, com os dados do bem e a UL destino.

Também dá para digitar o número da plaqueta ou buscar pelo nome do bem.

## Recursos

- Leitura de códigos de barras (Code 128, Code 39, ITF, EAN, QR Code e outros), usando o leitor nativo do aparelho quando existe e o [zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) em WebAssembly nos demais.
- Leitura do número impresso (OCR) com [Tesseract.js](https://github.com/naptha/tesseract.js).
- Fala o número e o nome do bem ao ler a plaqueta (pode ser desligada).
- Lanterna, bipe e vibração ao ler.
- **ATUALIZAÇÕES DE DADOS**: e-mails de quem envia e de quem recebe, e-mail do usuário, troca do PDF do acervo, histórico, exportação em CSV e cópia das configurações.
- Funciona sem internet: envios feitos offline ficam guardados e são enviados quando a conexão volta.
- Instalável na tela inicial do celular.

## Acervo patrimonial

O acervo é lido direto do PDF **"Relatório Analítico de Bens Móveis (Ordenado por Patrimônio)"**, dentro do próprio aparelho. O PDF e os dados dos bens **não** são enviados para nenhum servidor nem guardados neste repositório.

## Envio de e-mails

Os e-mails são enviados por um script do Google Apps Script (`apps-script/Code.gs`), publicado pela conta Google que vai enviar as mensagens.

1. Acesse [script.google.com](https://script.google.com) e crie um projeto.
2. Cole o conteúdo de `apps-script/Code.gs`.
3. Em **Configurações do projeto → Propriedades do script**, crie `TOKEN` com uma chave longa e secreta.
4. **Implantar → Nova implantação → App da Web**, com *Executar como: Eu* e *Quem pode acessar: Qualquer pessoa*. Autorize o envio de e-mails.
5. No app, em **ATUALIZAÇÕES DE DADOS**, cole o endereço `.../exec` e a mesma chave, e toque em **Enviar e-mail de teste**.

O script só envia o modelo de movimentação de patrimônio e exige a chave em todo envio.

## Publicação

O app é estático e roda no GitHub Pages (**Settings → Pages → Deploy from a branch → `main` / root**). A câmera do celular só funciona em endereço `https`.

## Estrutura

```
index.html              telas do app
css/style.css           visual
js/app.js               câmera, busca, envio, configurações
js/acervo-parser.js     leitura do PDF do acervo
js/db.js                armazenamento no aparelho (IndexedDB)
sw.js                   funcionamento offline
apps-script/Code.gs     serviço de envio de e-mails
```
