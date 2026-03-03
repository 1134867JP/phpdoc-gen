"use strict";

const vscode = require("vscode");

// ---------------------------------------------------------------------------
// Estado da extensão
// ---------------------------------------------------------------------------

const Estado = {
  timersDebounce: new Map(), // uri → timer
  ignorarProximoEvento: false,
};

// ---------------------------------------------------------------------------
// Activate / Deactivate
// ---------------------------------------------------------------------------

function activate(context) {
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(aoAlterarDocumento),
    vscode.commands.registerCommand(
      "phpdoc-gen.generateDoc",
      executarComandoGerarDoc,
    ),
  );
}

function deactivate() {
  Estado.timersDebounce.forEach((t) => clearTimeout(t));
  Estado.timersDebounce.clear();
}

// ---------------------------------------------------------------------------
// Listener de alterações no documento
// ---------------------------------------------------------------------------

function aoAlterarDocumento(evento) {
  if (Estado.ignorarProximoEvento) return;

  const documento = evento.document;
  if (documento.languageId !== "php" || !evento.contentChanges.length) return;

  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.toString() !== documento.uri.toString())
    return;

  const ultimaAlteracao =
    evento.contentChanges[evento.contentChanges.length - 1];
  if (!ultimaAlteracao.text.includes("\n")) return;

  const indiceLinha = ultimaAlteracao.range.start.line;
  if (indiceLinha < 0) return;

  const linhaDocBlock = encontrarLinhaDocBlock(documento, indiceLinha);
  if (linhaDocBlock === -1) return;

  agendarProcessamento(documento.uri.toString(), linhaDocBlock);
}

// ---------------------------------------------------------------------------
// Comando manual: phpdoc-gen.generateDoc
// ---------------------------------------------------------------------------

async function executarComandoGerarDoc() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== "php") {
    vscode.window.showWarningMessage("Abra um arquivo PHP para gerar PHPDoc");
    return;
  }

  const documento = editor.document;
  const indiceLinha = editor.selection.active.line;

  const proximaLinha = encontrarProximaLinhaNaoVazia(documento, indiceLinha);
  if (!proximaLinha) {
    vscode.window.showWarningMessage("Nenhum construto PHP encontrado");
    return;
  }

  const indentacao = extrairIndentacao(proximaLinha.texto);
  const docBlock = gerarBlocoDeDocumentacao(
    proximaLinha.texto,
    indentacao,
    documento,
    proximaLinha.indice,
  );

  if (!docBlock) {
    vscode.window.showWarningMessage("Nenhum construto PHP encontrado");
    return;
  }

  const edicao = new vscode.WorkspaceEdit();
  edicao.insert(
    documento.uri,
    new vscode.Position(proximaLinha.indice, 0),
    docBlock + "\n",
  );
  await vscode.workspace.applyEdit(edicao);
}

// ---------------------------------------------------------------------------
// Agendamento com debounce por documento
// ---------------------------------------------------------------------------

function agendarProcessamento(chaveUri, linhaDocBlock) {
  const timerExistente = Estado.timersDebounce.get(chaveUri);
  if (timerExistente) clearTimeout(timerExistente);

  const novoTimer = setTimeout(async () => {
    Estado.timersDebounce.delete(chaveUri);
    try {
      await processarDocBlock(linhaDocBlock);
    } catch (erro) {
      console.error("phpdoc-gen: erro ao processar mudança de texto", erro);
    }
  }, 150);

  Estado.timersDebounce.set(chaveUri, novoTimer);
}

// ---------------------------------------------------------------------------
// Processamento principal do DocBlock após debounce
// ---------------------------------------------------------------------------

async function processarDocBlock(indiceLinha) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const documento = editor.document;
  if (documento.languageId !== "php") return;
  if (indiceLinha >= documento.lineCount) return;

  const textoSemEspacos = documento.lineAt(indiceLinha).text.trim();
  if (textoSemEspacos !== "/**" && textoSemEspacos !== "/** */") return;

  const { quantidadeLinhas, indiceFim } = contarLinhasAutoGeradas(
    documento,
    indiceLinha,
  );
  if (quantidadeLinhas > 2) return;

  const proximaLinha = encontrarProximaLinhaNaoVazia(documento, indiceFim);
  if (!proximaLinha) return;

  const indentacao = extrairIndentacao(proximaLinha.texto);
  const docBlock = gerarBlocoDeDocumentacao(
    proximaLinha.texto,
    indentacao,
    documento,
    proximaLinha.indice,
  );
  if (!docBlock) return;

  await aplicarEdicaoDocBlock(
    editor,
    documento,
    indiceLinha,
    indiceFim,
    docBlock,
  );
}

// ---------------------------------------------------------------------------
// Aplicação da edição e reposicionamento do cursor
// ---------------------------------------------------------------------------

async function aplicarEdicaoDocBlock(
  editor,
  documento,
  indiceLinha,
  indiceFim,
  docBlock,
) {
  const edicao = new vscode.WorkspaceEdit();
  edicao.replace(
    documento.uri,
    new vscode.Range(
      new vscode.Position(indiceLinha, 0),
      new vscode.Position(indiceFim, 0),
    ),
    docBlock + "\n",
  );

  Estado.ignorarProximoEvento = true;
  try {
    const aplicado = await vscode.workspace.applyEdit(edicao);
    if (aplicado) {
      posicionarCursorNaDescricao(editor, documento, indiceLinha);
    }
  } finally {
    await new Promise((resolve) => setImmediate(resolve));
    Estado.ignorarProximoEvento = false;
  }
}

function posicionarCursorNaDescricao(editor, documento, indiceLinha) {
  const linhaDescricao = indiceLinha + 1;
  if (linhaDescricao >= documento.lineCount) return;

  const textoLinha = documento.lineAt(linhaDescricao).text;
  const posicao = new vscode.Position(linhaDescricao, textoLinha.length);
  editor.selection = new vscode.Selection(posicao, posicao);
}

// ---------------------------------------------------------------------------
// Geração do bloco de documentação
// ---------------------------------------------------------------------------

function gerarBlocoDeDocumentacao(
  linhaDeclaracao,
  indentacao,
  documento,
  indiceLinhaDeclaracao,
) {
  const linhaLimpa = linhaDeclaracao.trim();
  if (ehLinhaDeComentario(linhaLimpa)) return null;

  return (
    tentarGerarDocFuncao(
      linhaDeclaracao,
      indentacao,
      documento,
      indiceLinhaDeclaracao,
    ) ??
    tentarGerarDocClasse(linhaDeclaracao, indentacao) ??
    tentarGerarDocInterface(linhaDeclaracao, indentacao) ??
    tentarGerarDocPropriedade(linhaDeclaracao, indentacao) ??
    null
  );
}

// --- Função / Método ---

function tentarGerarDocFuncao(
  linhaDeclaracao,
  indentacao,
  documento,
  indiceLinhaDeclaracao,
) {
  const regex =
    /(?:(?:public|protected|private|static|abstract|final)\s+)*function\s+(\w+)\s*\(([^)]*)\)(?:\s*:\s*(\??[\w\\]+(?:\|[\w\\]+)*))?/;
  const match = linhaDeclaracao.match(regex);
  if (!match) return null;

  const nomeFuncao = match[1];
  const parametros = match[2].trim()
    ? match[2]
        .trim()
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
    : [];
  const tipoRetornoDeclarado = match[3] ? match[3].trim() : null;

  const linhas = [`${indentacao}/**`];

  for (const param of parametros) {
    const { nome, tipo } = analisarParametro(param);
    if (tipo) {
      linhas.push(`${indentacao} * @param ${tipo} ${nome}`);
    } else {
      linhas.push(`${indentacao} * @param ${nome}`);
    }
  }

  const excecoes = detectarExcecoes(documento, indiceLinhaDeclaracao);
  for (const excecao of excecoes) {
    linhas.push(`${indentacao} * @throws ${excecao}`);
  }

  if (!ehConstrutor(nomeFuncao)) {
    linhas.push(
      montarLinhaRetorno(
        tipoRetornoDeclarado,
        documento,
        indiceLinhaDeclaracao,
        indentacao,
      ),
    );
  }

  linhas.push(`${indentacao} */`);
  return linhas.join("\n");
}

function montarLinhaRetorno(
  tipoDeclarado,
  documento,
  indiceLinhaDeclaracao,
  indentacao,
) {
  if (tipoDeclarado) {
    return `${indentacao} * @return ${tipoDeclarado}`;
  }

  const tiposInferidos = detectarRetornos(documento, indiceLinhaDeclaracao);
  if (tiposInferidos.length === 0) {
    return `${indentacao} * @return void`;
  }

  let tiposFinais = tiposInferidos.map((t) =>
    t === "void" && tiposInferidos.length > 1 ? "null" : t,
  );
  tiposFinais = [...new Set(tiposFinais)];
  return `${indentacao} * @return ${tiposFinais.join("|")}`;
}

// --- Classe ---

function tentarGerarDocClasse(linhaDeclaracao, indentacao) {
  const match = linhaDeclaracao.match(
    /(?:(?:abstract|final)\s+)?class\s+(\w+)/,
  );
  if (!match) return null;
  return [
    `${indentacao}/**`,
    `${indentacao} * Class ${match[1]}`,
    `${indentacao} *`,
    `${indentacao} * @package`,
    `${indentacao} */`,
  ].join("\n");
}

// --- Interface ---

function tentarGerarDocInterface(linhaDeclaracao, indentacao) {
  const match = linhaDeclaracao.match(/interface\s+(\w+)/);
  if (!match) return null;
  return [
    `${indentacao}/**`,
    `${indentacao} * Interface ${match[1]}`,
    `${indentacao} *`,
    `${indentacao} * @package`,
    `${indentacao} */`,
  ].join("\n");
}

// --- Propriedade ---

function tentarGerarDocPropriedade(linhaDeclaracao, indentacao) {
  const match = linhaDeclaracao.match(
    /(?:(?:public|protected|private|static|readonly)\s+)*(?:(\??[\w\\]+(?:\|[\w\\]+)*)\s+)?(\$\w+)/,
  );
  if (!match) return null;

  const tipo = match[1] ? match[1].trim() : null;
  const nome = match[2];
  return [
    `${indentacao}/**`,
    tipo
      ? `${indentacao} * @var ${tipo} ${nome}`
      : `${indentacao} * @var ${nome}`,
    `${indentacao} */`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Detecção de retornos
// ---------------------------------------------------------------------------

function detectarRetornos(documento, linhaInicio) {
  const tiposEncontrados = [];
  const regexReturn = /\breturn\b(?:\s+([^;]*?))?(?:;|$)/;
  const ctx = criarContextoVarredura();

  for (let i = linhaInicio; i < documento.lineCount; i++) {
    const texto = processarLinhaParaVarredura(documento.lineAt(i).text, ctx);
    if (texto === null) continue;

    if (!ctx.encontrouCorpo && texto.includes(";") && !texto.includes("{")) {
      return tiposEncontrados;
    }

    if (ctx.encontrouCorpo) detectarClosure(texto, ctx);

    const resultado = atualizarNivelChaves(texto, ctx, () => [
      ...new Set(tiposEncontrados),
    ]);
    if (resultado !== undefined) return resultado;

    if (!ctx.encontrouCorpo || ctx.nivelClosures > 0 || ctx.nivelChaves < 1)
      continue;

    const match = texto.match(regexReturn);
    if (match) {
      tiposEncontrados.push(
        inferirTipoExpressao(match[1] ? match[1].trim() : ""),
      );
    }
  }

  return [...new Set(tiposEncontrados)];
}

// ---------------------------------------------------------------------------
// Detecção de exceções
// ---------------------------------------------------------------------------

function detectarExcecoes(documento, linhaInicio) {
  const ctx = criarContextoVarredura();
  const throwsDiretos = [];
  const chamadasMetodo = [];
  const tryCatchRegioes = [];
  const estadoTry = { pilha: [], aguardandoBrace: false, ultimoFechado: null };

  for (let i = linhaInicio; i < documento.lineCount; i++) {
    const texto = processarLinhaParaVarredura(documento.lineAt(i).text, ctx);
    if (texto === null) continue;

    if (ctx.encontrouCorpo) detectarClosure(texto, ctx);

    const resultado = atualizarNivelChavesComTry(
      texto,
      ctx,
      estadoTry,
      tryCatchRegioes,
      i,
      () =>
        resolverExcecoes(
          throwsDiretos,
          chamadasMetodo,
          tryCatchRegioes,
          documento,
          linhaInicio,
        ),
    );
    if (resultado !== undefined) return resultado;

    if (!ctx.encontrouCorpo) continue;

    if (ctx.nivelClosures === 0 && estadoTry.ultimoFechado) {
      capturarTiposCatch(texto, estadoTry);
    }

    if (ctx.nivelClosures === 0 && /\btry\s*$/.test(texto.trim())) {
      estadoTry.aguardandoBrace = true;
    }

    if (ctx.nivelClosures === 0 && ctx.nivelChaves >= 1) {
      coletarThrowsDiretos(texto, i, throwsDiretos);
      coletarChamadasMetodo(texto, i, chamadasMetodo);
    }
  }

  return resolverExcecoes(
    throwsDiretos,
    chamadasMetodo,
    tryCatchRegioes,
    documento,
    linhaInicio,
  );
}

function capturarTiposCatch(texto, estadoTry) {
  const match = texto.match(/\bcatch\s*\(\s*([\w\\|\s]+?)\s+\$/);
  if (match) {
    const tipos = match[1]
      .split("|")
      .map((t) => t.trim())
      .filter(Boolean);
    estadoTry.ultimoFechado.tiposCatch.push(...tipos);
  }
}

function coletarThrowsDiretos(texto, indiceLinha, lista) {
  const regex = /throw\s+new\s+(\\?[\w\\]+)/g;
  let match;
  while ((match = regex.exec(texto)) !== null) {
    lista.push({ tipo: match[1], linha: indiceLinha });
  }
}

function coletarChamadasMetodo(texto, indiceLinha, lista) {
  const regex = /(?:\$this->|self::|static::)(\w+)\s*\(/g;
  let match;
  while ((match = regex.exec(texto)) !== null) {
    lista.push({ nome: match[1], linha: indiceLinha });
  }
}

function resolverExcecoes(
  throwsDiretos,
  chamadasMetodo,
  tryCatchRegioes,
  documento,
  linhaMetodoAtual,
) {
  const excecoes = [];

  for (const t of throwsDiretos) {
    if (!excecaoCapturada(t.tipo, t.linha, tryCatchRegioes)) {
      if (!excecoes.includes(t.tipo)) excecoes.push(t.tipo);
    }
  }

  for (const chamada of chamadasMetodo) {
    const linhaDefinicao = encontrarDefinicaoMetodoDaClasse(
      documento,
      chamada.nome,
      linhaMetodoAtual,
    );
    if (linhaDefinicao < 0) continue;

    const throwsDoChamado =
      extrairThrowsDoDocBlock(documento, linhaDefinicao).length > 0
        ? extrairThrowsDoDocBlock(documento, linhaDefinicao)
        : detectarExcecoesDiretas(documento, linhaDefinicao);

    for (const tipo of throwsDoChamado) {
      if (!excecaoCapturada(tipo, chamada.linha, tryCatchRegioes)) {
        if (!excecoes.includes(tipo)) excecoes.push(tipo);
      }
    }
  }

  return excecoes;
}

function excecaoCapturada(tipoExcecao, linha, regioes) {
  return regioes.some(
    (regiao) =>
      linha >= regiao.linhaInicio &&
      linha <= regiao.linhaFim &&
      regiao.tiposCatch.some((tipoCatch) =>
        tiposCompativeis(tipoExcecao, tipoCatch),
      ),
  );
}

function tiposCompativeis(tipoExcecao, tipoCatch) {
  const normalizar = (t) => t.replace(/^\\/, "");
  const excNorm = normalizar(tipoExcecao);
  const catchNorm = normalizar(tipoCatch);

  if (excNorm === catchNorm) return true;
  if (excNorm.endsWith("\\" + catchNorm) || catchNorm.endsWith("\\" + excNorm))
    return true;
  if (catchNorm === "Exception" || catchNorm === "Throwable") return true;
  return false;
}

function extrairThrowsDoDocBlock(documento, linhaDefinicao) {
  const throws = [];
  for (let i = linhaDefinicao - 1; i >= 0; i--) {
    const texto = documento.lineAt(i).text.trim();
    const match = texto.match(/@throws\s+(\\?[\w\\]+)/);
    if (match) throws.push(match[1]);
    if (texto.startsWith("/**")) break;
    if (!texto.startsWith("*") && texto !== "*/") break;
  }
  return throws;
}

function detectarExcecoesDiretas(documento, linhaInicio) {
  const excecoes = [];
  const ctx = criarContextoVarredura();

  for (let i = linhaInicio; i < documento.lineCount; i++) {
    const texto = processarLinhaParaVarredura(documento.lineAt(i).text, ctx);
    if (texto === null) continue;

    if (ctx.encontrouCorpo) detectarClosure(texto, ctx);

    const resultado = atualizarNivelChaves(texto, ctx, () => excecoes);
    if (resultado !== undefined) return resultado;

    if (!ctx.encontrouCorpo || ctx.nivelClosures > 0 || ctx.nivelChaves < 1)
      continue;

    const regex = /throw\s+new\s+(\\?[\w\\]+)/g;
    let match;
    while ((match = regex.exec(texto)) !== null) {
      if (!excecoes.includes(match[1])) excecoes.push(match[1]);
    }
  }

  return excecoes;
}

// ---------------------------------------------------------------------------
// Contexto e utilitários de varredura
// ---------------------------------------------------------------------------

function criarContextoVarredura() {
  return {
    nivelChaves: 0,
    encontrouCorpo: false,
    nivelClosures: 0,
    emComentarioBloco: false,
  };
}

function processarLinhaParaVarredura(textoOriginal, ctx) {
  if (ctx.emComentarioBloco) {
    if (textoOriginal.includes("*/")) ctx.emComentarioBloco = false;
    return null;
  }
  if (textoOriginal.includes("/*") && !textoOriginal.includes("*/")) {
    ctx.emComentarioBloco = true;
  }
  return removerComentarioLinha(textoOriginal);
}

function detectarClosure(texto, ctx) {
  if (/\b(function\s*\(|fn\s*\()/.test(texto)) {
    ctx.nivelClosures++;
  }
}

function atualizarNivelChaves(texto, ctx, callbackFim) {
  for (const char of texto) {
    if (char === "{") {
      ctx.nivelChaves++;
      if (!ctx.encontrouCorpo) ctx.encontrouCorpo = true;
    } else if (char === "}") {
      ctx.nivelChaves--;
      if (ctx.nivelClosures > 0 && ctx.nivelChaves >= 1) ctx.nivelClosures--;
      if (ctx.encontrouCorpo && ctx.nivelChaves === 0) return callbackFim();
    }
  }
  return undefined;
}

function atualizarNivelChavesComTry(
  texto,
  ctx,
  estadoTry,
  tryCatchRegioes,
  indiceLinha,
  callbackFim,
) {
  for (let c = 0; c < texto.length; c++) {
    const char = texto[c];
    if (char === "{") {
      ctx.nivelChaves++;
      if (!ctx.encontrouCorpo) {
        ctx.encontrouCorpo = true;
      } else if (ctx.nivelClosures === 0) {
        const textoAntes = texto.substring(0, c);
        if (/\btry\s*$/.test(textoAntes) || estadoTry.aguardandoBrace) {
          const regiao = {
            linhaInicio: indiceLinha,
            linhaFim: -1,
            tiposCatch: [],
          };
          tryCatchRegioes.push(regiao);
          estadoTry.pilha.push({ nivelChaves: ctx.nivelChaves, regiao });
          estadoTry.aguardandoBrace = false;
        }
      }
    } else if (char === "}") {
      ctx.nivelChaves--;
      while (
        estadoTry.pilha.length > 0 &&
        ctx.nivelChaves <
          estadoTry.pilha[estadoTry.pilha.length - 1].nivelChaves
      ) {
        const removido = estadoTry.pilha.pop();
        removido.regiao.linhaFim = indiceLinha;
        estadoTry.ultimoFechado = removido.regiao;
      }
      if (ctx.nivelClosures > 0 && ctx.nivelChaves >= 1) ctx.nivelClosures--;
      if (ctx.encontrouCorpo && ctx.nivelChaves === 0) return callbackFim();
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Parsing de parâmetros PHP
// ---------------------------------------------------------------------------

function analisarParametro(strParametro) {
  const semValorPadrao = strParametro.split("=")[0].trim();
  const partes = semValorPadrao.split(/\s+/);
  const nome = partes[partes.length - 1];
  const tipo = partes.length > 1 ? partes.slice(0, -1).join(" ") : null;
  return { nome, tipo };
}

// ---------------------------------------------------------------------------
// Inferência de tipo por expressão
// ---------------------------------------------------------------------------

const INFERENCIAS_TIPO = [
  [/^['"]/, "string"],
  [/^-?\d+\.\d+$/, "float"],
  [/^-?\d+$/, "int"],
  [/^(true|false)$/i, "bool"],
  [/^(array\s*\(|\[)/i, "array"],
  [/^array_/, "array"],
  [/^\$this$/, "static"],
  [/^null$/, "null"],
];

function inferirTipoExpressao(expressao) {
  if (!expressao) return "void";

  const matchNew = expressao.match(/^new\s+([\w\\]+)/i);
  if (matchNew) return matchNew[1];

  for (const [regex, tipo] of INFERENCIAS_TIPO) {
    if (regex instanceof RegExp && regex.test(expressao)) return tipo;
  }

  return "mixed";
}

// ---------------------------------------------------------------------------
// Utilitários de documento
// ---------------------------------------------------------------------------

function encontrarLinhaDocBlock(documento, indiceLinha) {
  const inicio = Math.max(0, indiceLinha - 2);
  const fim = Math.min(documento.lineCount - 1, indiceLinha + 2);
  for (let i = inicio; i <= fim; i++) {
    const t = documento.lineAt(i).text.trim();
    if (t === "/**" || t === "/** */") return i;
  }
  return -1;
}

function contarLinhasAutoGeradas(documento, indiceLinha) {
  let indiceFim = indiceLinha + 1;
  let quantidadeLinhas = 0;

  for (let i = indiceLinha + 1; i < documento.lineCount; i++) {
    const linha = documento.lineAt(i).text.trim();
    if (linha === "*/" || /^\*\s*$/.test(linha)) {
      quantidadeLinhas++;
      indiceFim = i + 1;
    } else {
      break;
    }
  }

  return { quantidadeLinhas, indiceFim };
}

function encontrarProximaLinhaNaoVazia(documento, indiceInicio) {
  for (let i = indiceInicio; i < documento.lineCount; i++) {
    const texto = documento.lineAt(i).text;
    if (texto.trim().length > 0) return { indice: i, texto };
  }
  return null;
}

function encontrarDefinicaoMetodoDaClasse(
  documento,
  nomeMetodo,
  linhaReferencia,
) {
  const { linhaInicio, linhaFim } = encontrarEscopoClasse(
    documento,
    linhaReferencia,
  );
  const regex = new RegExp("\\bfunction\\s+" + nomeMetodo + "\\s*\\(");

  for (let i = linhaInicio; i <= linhaFim; i++) {
    if (i === linhaReferencia) continue;
    if (regex.test(documento.lineAt(i).text)) return i;
  }

  return -1;
}

function encontrarEscopoClasse(documento, linhaReferencia) {
  let linhaInicio = 0;
  for (let i = linhaReferencia; i >= 0; i--) {
    if (/(?:class|trait)\s+\w+/.test(documento.lineAt(i).text)) {
      linhaInicio = i;
      break;
    }
  }

  let nivelChaves = 0;
  let linhaFim = documento.lineCount - 1;
  for (let i = linhaInicio; i < documento.lineCount; i++) {
    for (const char of documento.lineAt(i).text) {
      if (char === "{") nivelChaves++;
      else if (char === "}") {
        nivelChaves--;
        if (nivelChaves === 0) {
          linhaFim = i;
          break;
        }
      }
    }
    if (nivelChaves === 0 && i > linhaInicio) break;
  }

  return { linhaInicio, linhaFim };
}

function extrairIndentacao(linha) {
  const match = linha.match(/^(\s*)/);
  return match ? match[1] : "";
}

function ehLinhaDeComentario(linha) {
  return (
    linha.startsWith("*") || linha.startsWith("/") || linha.startsWith("#")
  );
}

function ehConstrutor(nomeFuncao) {
  return nomeFuncao === "__construct" || nomeFuncao === "__destruct";
}

function removerComentarioLinha(texto) {
  let emString = false;
  let delimitadorString = "";

  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (!emString && (c === '"' || c === "'")) {
      emString = true;
      delimitadorString = c;
    } else if (emString && c === delimitadorString && texto[i - 1] !== "\\") {
      emString = false;
    } else if (!emString) {
      if (c === "/" && texto[i + 1] === "/") return texto.slice(0, i);
      if (c === "#" && texto[i + 1] !== "[") return texto.slice(0, i);
    }
  }

  return texto;
}

// ---------------------------------------------------------------------------

module.exports = { activate, deactivate };
