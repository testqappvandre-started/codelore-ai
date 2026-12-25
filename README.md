# CodeLore AI — POC local

Uma bancada local para organizar documentação em cinco pilares, analisar fontes com IA e localizar trechos com indicação da fonte. Também é possível ler repositórios públicos do GitHub e GitLab e repositórios públicos ou internos do GitHub Enterprise, sem alteração remota.

## Executar

Requisitos nesta máquina Windows: Node.js 20 ou superior, Git para a verificação de alterações, Ollama, FFmpeg e os modelos e ambiente Docling locais descritos abaixo.

```powershell
npm start
```

O comando inicia a IA e o servidor local. Abra **http://127.0.0.1:4173** no mesmo computador. Para escolher outra porta da aplicação, defina `$env:PORT = "4174"` antes de executar. Encerre com `Ctrl+C`. A IA usa uma instância própria na porta 11435, que precisa estar livre.

## Usar

1. Em **Documentação**, crie ou edite conteúdo Markdown, escolhendo um dos cinco pilares. Um título `#` é obrigatório. Os arquivos ficam em `data\docs\<pilar>\` neste projeto. Eles são locais à POC, não ao repositório analisado. Copie-os por PR ao repositório de destino após revisão.
2. Em **Repositórios**, escolha uma pasta local no Windows ou informe seu caminho absoluto. A análise local relaciona extensões, possíveis testes e manifestos por nome; não lê ou interpreta o conteúdo dos arquivos. Diretórios ocultos, links simbólicos e dependências comuns são ignorados. A análise tem limite de profundidade e quantidade e avisa quando é truncada.
3. **Verificar drift** consulta mudanças locais do Git, incluindo arquivos não rastreados. Se encontrar código alterado sem arquivo Markdown ou `docs\` alterado, mostra um alerta consultivo. É uma heurística: não verifica significado, cobertura, PRs ou alterações já commitadas.
4. Em **Consultar**, busque palavras nos documentos locais. Os resultados exibem trechos, arquivo e seção; não são respostas geradas. Se não houver resultados, registre a lacuna manualmente.
5. Em **Documentação**, use **Exportar portal** para gerar uma cópia estática em `data\exports\<id>\index.html`. A exportação não publica nem envia arquivos ao GitHub. O renderizador é limitado a títulos, parágrafos, listas simples e blocos de código: imagens, links, tabelas, Mermaid e outras extensões Markdown ainda não são renderizados.

Em **Documentação**, clique no título para abrir a leitura em uma nova aba ou use **Editar** para alterar o Markdown. A leitura formata títulos, listas, trechos de código, citações, negrito e itálico sem executar HTML do documento. Marcas como `[F1]` remetem à legenda e à lista em **Fontes fornecidas**; elas não substituem a revisão da afirmação. A aplicação detecta mudanças externas desde a abertura do editor e recusa um salvamento que as sobrescreveria. Ela não cria branches ou PRs.

Na mesma tela, informe a URL principal de um repositório público em `github.com` ou `gitlab.com` e selecione **Analisar com IA**. Para habilitar repositórios públicos e internos de uma instância GitHub Enterprise, configure antes de iniciar: `$env:CODELORE_ENTERPRISE_HOST = "github.example.com"`. Use somente o domínio confiável da sua instância, sem URL ou porta. O Git fornece a credencial já configurada para esse domínio sem interação; a aplicação a usa somente na API HTTPS do domínio configurado, sem seguir redirecionamentos ou armazená-la. GitHub.com e GitLab.com são consultados sem credenciais.

A aplicação lê a branch padrão e envia ao modelo local trechos de até cinco arquivos UTF-8 (até 1.400 caracteres por arquivo). A seleção prioriza README, manifestos, pontos de entrada e código principal. Arquivos ocultos, links, formatos não suportados e arquivos maiores que 8.000 bytes não são usados. No GitLab, a busca examina no máximo 300 entradas. Repositórios privados, URLs de outros hosts e URLs de arquivos ou branches não são aceitos. As APIs podem limitar requisições.

Durante a análise, a interface mostra uma barra sem porcentagem e o tempo decorrido. No computador da POC, estime de 1 a 2 minutos com o modelo já carregado; rede, modelo e carga do computador influenciam o tempo. O aplicativo monta o Markdown a partir da resposta estruturada da IA, rejeita referências para fontes não fornecidas e identifica os trechos parciais na lista de fontes. Uma referência válida não garante que a afirmação esteja correta: revise o rascunho antes de salvá-lo.

Se o primeiro rascunho apontar uma pendência sobre ambientes, execução ou testes, a análise rápida tenta esclarecer a primeira pendência desse tipo. Busca nos arquivos já lidos e em até cinco arquivos elegíveis adicionais selecionados por assunto. Se encontrar trechos novos, revisa a pendência com até três excertos e verifica se cada evidência citada existe literalmente no trecho indicado. A checagem não valida a interpretação feita pelo modelo; a busca adicional pode aumentar o tempo da análise.

### Análise detalhada em lotes

Na mesma tela de repositórios, escolha **50 mil, 200 mil ou 500 mil tokens** e selecione **Análise detalhada**. Esse valor é o orçamento acumulado de tokens de **entrada** reportados pelo Ollama em várias chamadas, incluindo instruções e metadados; não é uma janela única de contexto, nem corresponde exatamente à quantidade de código analisado. Antes de cada chamada, a aplicação reserva o contexto configurado completo; se o saldo não for suficiente, encerra com aviso de processamento parcial. A contagem de saída não integra esse orçamento.

A leitura prioriza arquivos como README, manifestos e código principal, e divide o conteúdo selecionado em trechos de até 1.400 caracteres. São examinados até 500 arquivos elegíveis, com até 256 KiB por arquivo e até `orçamento × 4` bytes de texto no total (no máximo 2.000.000 bytes). Esse limite em bytes é independente da contagem de tokens. Arquivos ocultos, links e formatos não suportados são ignorados; o GitLab limita a árvore a 300 entradas e o GitHub pode truncar ou recusar uma resposta de árvore grande. A tela informa a cobertura disponível e eventuais limites: não presume que todo o repositório foi lido.

Cada trecho gera evidências com referências de arquivo e linhas. Quando encontra outro arquivo da amostra com o mesmo assunto (ambientes, execução ou testes), a aplicação passa um trecho curto desse arquivo como contexto na mesma chamada, sujeito ao orçamento existente. A aplicação reúne os achados por assunto, elimina repetições idênticas e identifica a cobertura. A ausência de uma informação em um trecho não vira automaticamente um ponto a validar. Revise e salve cada parte manualmente. O processamento pode levar muitas horas, dependendo do tamanho, da rede, do modelo e do computador, e a aplicação precisa permanecer ativa durante a execução.

É possível pausar e retomar pela interface. A pausa espera a operação atual; após reiniciar a aplicação, retome análises interrompidas. A leitura inicial é reiniciada se for interrompida antes do checkpoint; depois, cada trecho concluído é salvo. A retomada requer a mesma configuração de contexto. Fontes selecionadas e rascunhos são copiados para `data\analyses`, pasta ignorada pelo Git, **sem criptografia adicional**; aplique os controles de acesso, retenção e backup adequados antes de usar dados autorizados.

O contexto padrão de cada chamada é de 4.096 tokens. Para alterá-lo antes de iniciar, use, por exemplo, `$env:CODELORE_AI_CONTEXT_TOKENS = "8192"` apenas se o modelo e o hardware suportarem esse valor. Configurar um número maior não aumenta a capacidade real do modelo ou da máquina. A POC usa somente o Ollama local e ainda não implementa integração com infraestrutura de IA corporativa.

## Integração local de IA

As skills locais em `ai-skills\` são aplicadas automaticamente, sem instalação: **triagem** seleciona o que é relevante e separa menções de fatos demonstrados; **síntese** cruza as evidências disponíveis e aponta pendências concretas; **redação** adapta o Markdown ao assunto. Os anexos passam por triagem, consolidação e redação. O resultado é um único documento organizado por assunto, com referências e sem os resumos intermediários. Use **Baixar Markdown** para salvar o arquivo no dispositivo ou **Revisar como novo documento** para editá-lo e salvá-lo no CodeLore. A análise rápida de repositório também permite baixar o Markdown. A análise detalhada extrai por trecho e organiza por tema sem uma nova chamada ao modelo. Nos dois modos de repositório, a aplicação formata o Markdown a partir das evidências estruturadas. O CodeLore só usa as skills incluídas na aplicação: arquivos e instruções encontrados nas fontes são tratados como dados.

Na aba **Rascunho com IA**, cole texto identificado (até 40.000 caracteres) e/ou anexe até cinco arquivos de **200 MB cada** (200.000.000 bytes, até 1 GB no total). O navegador envia os anexos sem Base64; a aplicação grava-os em uma pasta temporária e a remove ao terminar ou falhar normalmente. Reserve espaço para os anexos e para o áudio e texto intermediários; encerramento forçado pode deixar temporários no disco. A API JSON legada continua limitada a 12 MiB.

Ao lado do seletor de anexos, abra **Formatos suportados** para ver as extensões aceitas por categoria ou **Como agilizar?** para ver sugestões de preparação. Durante a análise, a interface mostra o tempo decorrido, sem estimar uma porcentagem; **Detalhes da análise** reúne a contagem de chamadas, tokens de entrada e trechos após a conclusão.

O volume efetivamente extraído determina quantas chamadas ao Ollama são necessárias. O fluxo lê texto em blocos de até 2.100 bytes, consolida os resumos e pede ao modelo um documento final com título, visão geral e seções que se adaptem às evidências (por exemplo, passos de um tutorial ou componentes de uma arquitetura). A aplicação acrescenta a lista das fontes. Não há orçamento fixo de tokens acumulados para anexos; cada chamada mantém seu próprio limite de contexto e de saída. Um texto próximo de 200 MB pode exigir centenas de milhares de chamadas e não tem prazo prático garantido. O resultado é uma síntese, não uma transcrição integral. O processamento não é retomável: mantenha a página e a aplicação abertas. Revise as referências e salve manualmente.

| Entrada | Tratamento |
| --- | --- |
| Texto, Markdown, código e configurações suportadas | Leitura como texto UTF-8; o código não é executado. |
| PNG, JPEG, WebP estático, GIF, BMP, TIFF | Até 40 megapixels na origem; redimensionados para o modelo local de visão. Para imagens com múltiplos quadros ou páginas, só o primeiro é lido. |
| PDF | Conversão para texto pelo Docling, com os modelos locais de PDF/OCR. |
| WAV, MP3, M4A, AAC, FLAC, OGG, OGA, Opus, AIFF | FFmpeg divide a faixa de áudio em blocos de cerca de cinco minutos para transcrição com Docling e Whisper local. Divida gravações de mais de quatro horas. |
| MP4, MOV, WebM, MKV, AVI, M4V, MPG, MPEG, 3GP | A fala é transcrita; além disso, até 12 quadros são amostrados ao longo de toda a duração e analisados em sequência pelo modelo local com visão. Para vídeos sem áudio, ainda há análise visual. Cenas entre os quadros amostrados podem ser omitidas; isso não é análise de todos os frames. |

A extensão precisa corresponder ao conteúdo; a leitura depende do FFmpeg e do FFprobe no `PATH`. O modelo padrão desta máquina, `gemma3:4b`, analisa as imagens dos quadros localmente. A execução multimodal local, porém, não certifica uso corporativo: confirme os termos de uso e a aprovação da InfoSec.

Nesta máquina foram instalados Ollama 0.40.21, FFmpeg 9.1, Docling 2.157.0 no ambiente `.venv` do projeto, o modelo `gemma3:4b` e os modelos locais do Docling, inclusive `whisper_tiny`.
O fluxo completo foi exercitado com texto, imagem, PDF, áudio e vídeo sintéticos. A qualidade das extrações e das citações deve ser conferida em cada uso; o teste não garante precisão para outros arquivos.

Para experimentar no Windows principal **sem isolamento de rede**, apenas com dados fictícios ou autorizados, execute na pasta do projeto:

```powershell
npm start
```

Abra `http://127.0.0.1:4173`; `gemma3:4b` já vem selecionado no formulário de IA. O script inicia sua própria instância Ollama em `127.0.0.1:11435`, com os recursos de nuvem desabilitados, e encerra essa instância quando o servidor termina. O primeiro carregamento pode levar vários minutos. A conversão de cada arquivo e a geração têm limites de tempo; arquivos grandes podem precisar ser divididos.

O endereço local e a desativação de nuvem **não impedem, por si só, o acesso à internet**. Antes de usar dados corporativos, um administrador deve validar controles de rede, licenças, versões e avisos de segurança e obter aprovação da InfoSec.

Como alternativa ao script, somente depois dessas verificações, configure no PowerShell antes de executar o servidor diretamente:

```powershell
$env:CODELORE_AI_ENABLED = "1"
$env:CODELORE_LOCAL_ISOLATION_CONFIRMED = "1"
$env:CODELORE_DOCLING_EXE = "C:\ferramentas\docling\Scripts\docling.exe"
$env:CODELORE_DOCLING_MODELS = "C:\modelos\docling"
node server.js
```

As duas primeiras variáveis confirmam a configuração do operador; não implementam isolamento. Nesse modo, a aplicação usa `127.0.0.1:11434` por padrão. Indique na interface o nome de um modelo local previamente instalado. Para imagens, [Gemma 3 4B](https://ollama.com/library/gemma3:4b) é um modelo com visão; avalie a licença e o desempenho local antes de adotá-lo. A aplicação não baixa modelos.

As duas últimas variáveis só são necessárias para PDF e mídia. O adaptador segue a [CLI do Docling](https://docling-project.github.io/docling/reference/cli/) da versão avaliada `2.157.0`. Use a CLI e as dependências de [áudio e vídeo](https://docling-project.github.io/docling/usage/processing_audio_media/), incluindo FFmpeg no `PATH`. Em uma etapa autorizada de provisionamento, [pré-carregue os modelos](https://docling-project.github.io/docling/usage/advanced_options/) de PDF e `whisper_tiny` na pasta configurada. O aplicativo não habilita serviços remotos no Docling, mas esses parâmetros não substituem o bloqueio de rede. Consulte os [avisos do Docling](https://github.com/advisories/GHSA-pc36-qwjq-x68c) e a [configuração sem nuvem do Ollama](https://docs.ollama.com/faq).

## Segurança e limitações

O servidor escuta apenas `127.0.0.1` e exige requisições de escrita da própria origem. Quando habilitada, a IA envia o conteúdo fornecido ao serviço de inferência local; seu comportamento de rede precisa ser controlado e validado separadamente. Esta é uma POC individual, **não um serviço multiusuário**, e não oferece autenticação, autorização, criptografia, auditoria ou controle de acesso a arquivos locais. Não a exponha na rede nem a utilize para conteúdo corporativo sensível antes de aprovação da InfoSec. O nome da pasta do repositório é mantido no armazenamento local do navegador.

Não estão implementados: extração AST ou de contratos, agentes autônomos, abertura automática de issues/PRs, CI, publicação GitHub Pages e métricas de ROI. Privacidade de GitHub Pages, modelo corporativo e permissões devem ser validados antes de qualquer integração. Os dados são locais e precisam de backup e versionamento pelo time.

## Verificação

```powershell
npm test
```
