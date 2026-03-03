# PHPDoc Generator

Uma extensão simples e inteligente para gerar blocos de documentação PHPDoc no VS Code.

## Como usar

No seu arquivo PHP, digite `/**` na linha imediatamente acima de uma **Classe**, **Método**, **Interface** ou **Propriedade** e pressione **Enter**. 

A extensão irá analisar o seu código e gerar o bloco de documentação automaticamente, colocando o cursor no lugar exato para você escrever a descrição.

## Funcionalidades

- **Auto-completar da Assinatura**: Detecta automaticamente as variáveis e adiciona as tags `@param` com seus respectivos tipos.
- **Inferência de `@return`**: Lê o corpo do método para deduzir o tipo de retorno, mesmo quando não declarado na assinatura (ex: `string|int|null` ou `void`).
- **Inferência de `@throws` avançada**: Detecta tipos de exceções lançadas (`throw new Excecao()`) no corpo da função e também as que são ativadas ao chamar outros métodos, filtrando as que já foram tratadas em blocos `try-catch`.
- **Posicionamento prático**: Mantém o fluxo de digitação natural, sem apagar seu cursor se você editar o bloco gerado.

## Instalação Manual

2. Abra o VS Code e vá na aba de **Extensões** (`Ctrl+Shift+X`).
3. Clique nos três pontinhos (`...`) no canto superior direito e selecione **"Instalar a partir de um VSIX..."**.
4. Selecione o arquivo `.vsix` e pronto!