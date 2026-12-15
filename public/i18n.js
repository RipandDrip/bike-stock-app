// Português (Brasil). The English text is the key; anything missing here shows in English.
// To fix a word: change the text on the right, keep the English on the left exactly as it is.
'use strict';
const PT = {
  // menu and pages
  'Menu': 'Menu', 'Parts': 'Peças', 'Categories': 'Categorias', 'Settings': 'Configurações',
  'Stock, colours & used': 'Estoque, cores e usadas', 'Bikes, groups & number ranges': 'Bikes, grupos e faixas de números',
  'Shops, backups, history': 'Lojas, backups, histórico',
  'Coming next: orders and deliveries, sending to shops, stock counts and reports.': 'Em breve: pedidos e entregas, envio para lojas, contagens de estoque e relatórios.',
  'Loading…': 'Carregando…', 'Start by adding your categories.': 'Comece adicionando suas categorias.', 'Go to Categories': 'Ir para Categorias',

  // parts list
  'New part': 'Nova peça', 'Edit part': 'Editar peça', 'Search: name, order name, Part ID or SKU': 'Buscar: nome, nome do pedido, ID da peça ou SKU',
  'All': 'Todas', 'All in {x}': 'Tudo em {x}', 'New & used': 'Novas e usadas', 'New only': 'Só novas', 'Used only': 'Só usadas',
  'Archived': 'Arquivada', 'Below zero': 'Abaixo de zero', 'No parts match.': 'Nenhuma peça encontrada.',
  '{n} parts · {u} in stock · {v} at cost': '{n} peças · {u} em estoque · {v} a preço de custo',
  'Used: {n}': 'Usadas: {n}', 'Stock: {n} new · {u} used': 'Estoque: {n} novas · {u} usadas', 'Stock: {n}': 'Estoque: {n}', '{n} colours': '{n} cores',

  // part details
  'Part ID': 'ID da peça', 'Order name': 'Nome do pedido', "Order name (the factory's name)": 'Nome do pedido (nome usado pela fábrica)',
  'Category': 'Categoria', 'No category': 'Sem categoria', 'Cost price': 'Preço de custo', 'Sell price': 'Preço de venda', 'Notes': 'Observações',
  'Version': 'Versão', 'Stock': 'Estoque', 'Cost': 'Custo', 'Colour': 'Cor', 'No colour': 'Sem cor', 'Used': 'Usada', 'SKU': 'SKU',
  'Edit': 'Editar', 'Add used stock': 'Adicionar estoque usado', 'Adjust stock': 'Ajustar estoque', 'History': 'Histórico',
  'Restore': 'Restaurar', 'Restored': 'Restaurado',

  // used stock
  'How many': 'Quantidade', 'Cost per unit (£)': 'Custo por unidade (£)', 'Note (optional)': 'Observação (opcional)',
  'e.g. from a stripped bike': 'ex.: de uma bike desmontada', 'Add': 'Adicionar', 'Cancel': 'Cancelar',
  'Used version {s}: {n} in stock now.': 'Versão usada {s}: {n} em estoque agora.',
  'First used stock for this one: a Used version with SKU {s} will be made.': 'Primeiro estoque usado desta peça: será criada uma versão Usada com SKU {s}.',
  'Added. {s} now has {n}': 'Adicionado. {s} agora tem {n}',

  // adjust stock
  'Remove': 'Remover', 'Note': 'Observação', 'Save': 'Salvar', 'Damaged': 'Danificada', 'Lost': 'Perdida', 'Found': 'Encontrada',
  'Miscounted': 'Contagem errada', 'Other': 'Outro', '{n} in stock now': '{n} em estoque agora',
  'Saved. Stock is now {n}': 'Salvo. Estoque agora: {n}',
  'Stock is {s}. This would make it {a}. Are you sure?': 'O estoque é {s}. Isso deixaria {a}. Tem certeza?',
  'Yes, save anyway': 'Sim, salvar mesmo assim',

  // history
  'Stock movements': 'Movimentações de estoque', 'Changes': 'Alterações', 'No movements yet.': 'Nenhuma movimentação ainda.',
  'No changes yet.': 'Nenhuma alteração ainda.', 'Close': 'Fechar',
  'Opening stock': 'Estoque inicial', 'Received': 'Recebido', 'Sent to shop': 'Enviado para loja', 'Adjustment': 'Ajuste', 'Count': 'Contagem',
  'Used stock added': 'Estoque usado adicionado',
  'Part': 'Peça', 'Photo': 'Foto', 'Account': 'Conta', 'Backup': 'Backup', 'changed': 'alterado',
  'add': 'adicionado', 'edit': 'alterado', 'archive': 'arquivado', 'restore': 'restaurado', 'adjustment': 'ajuste',
  'used stock added': 'estoque usado adicionado', 'sign in': 'entrou', 'failed sign-in': 'falha ao entrar',
  'failed sign-in (wrong password)': 'falha ao entrar (senha errada)', 'locked (wrong passwords)': 'bloqueado (senhas erradas)',
  'setup owner': 'conta criada', 'changed password': 'senha alterada', 'signed out everywhere': 'saiu em todos os aparelhos',
  'downloaded backup': 'backup baixado',
  'Range from': 'Faixa de', 'Range to': 'Faixa até', 'Shops': 'Lojas', 'Name': 'Nome',

  // part form
  'Choose…': 'Escolha…', 'Cost price (£)': 'Preço de custo (£)', 'Sell price (£)': 'Preço de venda (£)',
  'Colours and SKUs': 'Cores e SKUs', 'Colour (blank = no colour)': 'Cor (vazio = sem cor)', 'Qty': 'Qtd', 'Starting quantity': 'Quantidade inicial',
  'One line per colour, each with its own stock. No colours? Leave the colour blank. SKU fills in by itself if left empty.':
    'Uma linha por cor, cada uma com seu próprio estoque. Sem cores? Deixe a cor vazia. O SKU é preenchido sozinho se ficar vazio.',
  'Each line is counted separately. Used versions are added with "Add used stock".': 'Cada linha é contada separadamente. Versões usadas são adicionadas com "Adicionar estoque usado".',
  'Add colour': 'Adicionar cor', 'Photos': 'Fotos', 'Add photo': 'Adicionar foto', 'Photos upload when you press Save.': 'As fotos são enviadas quando você clicar em Salvar.',
  'No photos yet.': 'Nenhuma foto ainda.', 'Remove photo': 'Remover foto', 'Archive': 'Arquivar',
  'This category has no number range.': 'Esta categoria não tem faixa de números.', 'Next free ID in {r}': 'Próximo ID livre em {r}',
  'No free IDs left in {r}': 'Não há IDs livres em {r}', "Outside this category's range ({r})": 'Fora da faixa desta categoria ({r})', 'Range {r}': 'Faixa {r}',
  'A part needs at least one line': 'Uma peça precisa de pelo menos uma linha', '{n} photo(s) will upload when you save': '{n} foto(s) serão enviadas ao salvar',
  'Cost price looks wrong': 'O preço de custo parece errado', 'Sell price looks wrong': 'O preço de venda parece errado',
  'Part saved': 'Peça salva', 'Saved': 'Salvo', 'That file is not a photo': 'Esse arquivo não é uma foto', 'Upload failed': 'Falha no envio',

  // categories
  'Main category': 'Categoria principal', 'Sub-category': 'Subcategoria', 'New main category': 'Nova categoria principal',
  'New sub-category in {x}': 'Nova subcategoria em {x}', 'Edit category': 'Editar categoria', 'Part ID range from': 'Faixa de ID da peça: de', 'to': 'até',
  'Optional. Ranges must not overlap.': 'Opcional. As faixas não podem se sobrepor.', '{n} parts': '{n} peças',
  'No categories yet. Add your first main category.': 'Nenhuma categoria ainda. Adicione sua primeira categoria principal.',
  'Show archived': 'Mostrar arquivadas', 'Hide archived': 'Ocultar arquivadas',
  'Main categories (e.g. Eskuta, Premium, Other Bikes, Accessories, Shared) with sub-categories inside. A number range (e.g. 1000–1999) lets the app suggest the next free Part ID.':
    'Categorias principais (ex.: Eskuta, Premium, Outras Bikes, Acessórios, Compartilhadas) com subcategorias dentro. Uma faixa de números (ex.: 1000–1999) permite que o app sugira o próximo ID livre.',

  // settings
  'Change log': 'Registro de alterações', 'My account': 'Minha conta', 'Backups': 'Backups',
  'The two shops you send stock to.': 'As duas lojas para onde você envia estoque.', 'Shop 1 name': 'Nome da loja 1', 'Shop 2 name': 'Nome da loja 2',
  'Download a backup now': 'Baixar um backup agora', 'With photos': 'Com fotos', 'Download backup': 'Baixar backup',
  'Saves everything (parts, categories, stock movements, settings, change log) as one file. Keep it somewhere safe, e.g. Google Drive.':
    'Salva tudo (peças, categorias, movimentações, configurações, registro de alterações) em um arquivo. Guarde em lugar seguro, ex.: Google Drive.',
  'Extra safety: Cloudflare can also roll the database back to any minute in the last 7 days.':
    'Segurança extra: a Cloudflare também pode voltar o banco de dados para qualquer minuto dos últimos 7 dias.',
  'Search': 'Buscar', 'Show more': 'Mostrar mais', 'Nothing found.': 'Nada encontrado.',

  // sign-in and account
  'Sign in': 'Entrar', 'Email': 'E-mail', 'Password': 'Senha', 'Please sign in again': 'Entre novamente',
  'Create your account': 'Crie sua conta', 'First time only. You need the one-time setup code from Claude.': 'Só na primeira vez. Você precisa do código de configuração enviado pelo Claude.',
  'Setup code': 'Código de configuração', 'Your name': 'Seu nome', 'Email (you sign in with this)': 'E-mail (para entrar)',
  'Password (at least 10 characters)': 'Senha (pelo menos 10 caracteres)', 'Password again': 'Repita a senha', 'Create account': 'Criar conta',
  "The passwords don't match": 'As senhas não são iguais', 'Account created': 'Conta criada',
  'Install app on this device': 'Instalar o app neste aparelho', 'Sign out on all devices': 'Sair em todos os aparelhos', 'Sign out': 'Sair',
  'Change password': 'Alterar senha', 'Current password': 'Senha atual', 'New password (at least 10 characters)': 'Nova senha (pelo menos 10 caracteres)',
  'New password again': 'Repita a nova senha', "The new passwords don't match": 'As novas senhas não são iguais',
  'Password changed. Other devices are signed out.': 'Senha alterada. Os outros aparelhos foram desconectados.',
  'Could not reach the app:': 'Não foi possível acessar o app:',

  // messages from the server
  'Something went wrong': 'Algo deu errado', 'Please sign in': 'Entre para continuar', 'Email or password is wrong': 'E-mail ou senha errados',
  'Too many wrong tries. Try again in 15 minutes': 'Muitas tentativas erradas. Tente de novo em 15 minutos',
  'Setup code is wrong': 'Código de configuração errado', 'Setup is already done': 'A configuração já foi feita',
  'Enter a valid email address': 'Digite um e-mail válido', 'Password must be at least 10 characters': 'A senha precisa ter pelo menos 10 caracteres',
  'Current password is wrong': 'A senha atual está errada', 'Choose a category': 'Escolha uma categoria', 'Category not found': 'Categoria não encontrada',
  'Part ID must be a number (up to 6 digits)': 'O ID da peça deve ser um número (até 6 dígitos)', 'Name is required': 'O nome é obrigatório',
  'SKU is required': 'O SKU é obrigatório', 'SKU can only use letters, numbers and - . / _': 'O SKU só pode ter letras, números e - . / _',
  'Each colour needs a name': 'Cada cor precisa de um nome', 'Enter the colour': 'Digite a cor', 'That version already exists': 'Essa versão já existe',
  'That version exists but is archived. Restore it instead': 'Essa versão existe mas está arquivada. Restaure-a',
  'This part has no colours yet. Edit its first version and give it a colour, then add more colours':
    'Esta peça ainda não tem cores. Dê uma cor à primeira linha e depois adicione mais cores',
  'A part needs at least one version. Archive the whole part instead': 'Uma peça precisa de pelo menos uma versão. Arquive a peça inteira',
  'Choose one of the part\'s colours': 'Escolha uma das cores da peça', 'Choose a reason': 'Escolha um motivo', 'Write a note to say why': 'Escreva uma observação explicando o motivo',
  'Quantity must be a whole number': 'A quantidade deve ser um número inteiro', 'Starting quantity must be a whole number': 'A quantidade inicial deve ser um número inteiro',
  'This part is archived': 'Esta peça está arquivada', 'Part not found': 'Peça não encontrada', 'Not found': 'Não encontrado',
  'Fill in both ends of the number range, or neither': 'Preencha os dois lados da faixa, ou nenhum',
  'Number range: "from" must be lower than "to"': 'Faixa: "de" deve ser menor que "até"', 'Number range looks wrong': 'A faixa de números parece errada',
  'Archive its sub-categories first': 'Arquive as subcategorias primeiro', 'Restore its main category first': 'Restaure a categoria principal primeiro',
  'Its category is archived. Restore the category first, or edit the part': 'A categoria está arquivada. Restaure a categoria ou edite a peça',
  'Sub-categories can only go inside a main category': 'Subcategorias só podem ficar dentro de uma categoria principal',
  'Photo is too large': 'A foto é grande demais', 'Photo must be JPEG, PNG or WebP': 'A foto deve ser JPEG, PNG ou WebP',
  'That Part ID or SKU is already used': 'Esse ID de peça ou SKU já está em uso', 'Enter both shop names': 'Digite os nomes das duas lojas',
  'Too many colours': 'Cores demais', 'Request refused': 'Pedido recusado', 'Bad request': 'Pedido inválido',
  // import
  'Import from Excel': 'Importar do Excel', 'No "ID" column found': 'Coluna "ID" não encontrada', 'No "Name" column found': 'Coluna "Name" não encontrada',
  'Row {r}: missing ID': 'Linha {r}: falta o ID', 'Row {r}: ID "{x}" is not a number': 'Linha {r}: o ID "{x}" não é um número',
  'Row {r}: ID {x} is already in the app': 'Linha {r}: o ID {x} já está no app',
  'Row {r}: quantity "{x}" is not a whole number': 'Linha {r}: a quantidade "{x}" não é um número inteiro',
  'Row {r}: cost "{x}" looks wrong': 'Linha {r}: o custo "{x}" parece errado', 'Row {r}: sell price "{x}" looks wrong': 'Linha {r}: o preço de venda "{x}" parece errado',
  'Row {r}: missing name': 'Linha {r}: falta o nome', 'Row {r}: no category has a range that includes ID {x}': 'Linha {r}: nenhuma categoria tem uma faixa que inclua o ID {x}',
  'Row {r}: ID {x} has a different name ("{n}"); keeping "{k}"': 'Linha {r}: o ID {x} tem outro nome ("{n}"); mantendo "{k}"',
  'Row {r}: ID {x} is listed twice{c}': 'Linha {r}: o ID {x} aparece duas vezes{c}',
  'Row {r}: ID {x} has several rows, so each needs a colour': 'Linha {r}: o ID {x} tem várias linhas, então cada uma precisa de uma cor',
  'SKU {s} is used twice': 'O SKU {s} é usado duas vezes',
  'In Excel, make sure row 1 has the column names: ID, Name, Quantity, Cost, Sell, Colour (Order name and SKU are optional).':
    'No Excel, a linha 1 deve ter os nomes das colunas: ID, Name, Quantity, Cost, Sell, Colour (Order name e SKU são opcionais).',
  'A part with several colours: one row per colour, same ID.': 'Peça com várias cores: uma linha por cor, com o mesmo ID.',
  'Click File → Save a copy (or Save As) → choose "CSV UTF-8 (Comma delimited) (*.csv)" → Save.': 'Clique em Arquivo → Salvar uma cópia (ou Salvar como) → escolha "CSV UTF-8 (separado por vírgulas) (*.csv)" → Salvar.',
  'Choose that .csv file below. Nothing is saved until you press Import.': 'Escolha esse arquivo .csv abaixo. Nada é salvo até você clicar em Importar.',
  "Each part gets its category from its ID and the categories' number ranges, so set those up first.": 'Cada peça recebe a categoria pelo ID e pelas faixas de números das categorias, então configure-as primeiro.',
  'Choose CSV file': 'Escolher arquivo CSV', 'That is an Excel file. Save it as CSV first (step 3).': 'Esse é um arquivo do Excel. Salve como CSV primeiro (passo 3).',
  'Fix these in Excel, save again and re-choose the file': 'Corrija isto no Excel, salve de novo e escolha o arquivo outra vez',
  '…and {n} more': '…e mais {n}', 'Check': 'Confira', '{n} parts ({v} colour lines, {u} units) ready to import.': '{n} peças ({v} linhas de cor, {u} unidades) prontas para importar.',
  'Import {n} parts': 'Importar {n} peças', 'Imported {n} of {m}…': 'Importadas {n} de {m}…', 'Done: {n} parts imported.': 'Pronto: {n} peças importadas.', 'Not imported:': 'Não importadas:',
};

// Server messages with names or numbers in them
const PT_PATTERNS = [
  [/^Part ID (\d+) is already used by "(.*)"( \(archived\))?$/, (n, x, a) => `O ID ${n} já é usado por "${x}"${a ? ' (arquivada)' : ''}`],
  [/^SKU (\S+) is already used by (.*)$/, (s, x) => `O SKU ${s} já é usado por ${x}`],
  [/^SKU (\S+) is listed twice$/, (s) => `O SKU ${s} aparece duas vezes`],
  [/^Colour "(.*)" is listed twice$/, (c) => `A cor "${c}" aparece duas vezes`],
  [/^That number range overlaps with "(.*)"$/, (x) => `Essa faixa de números se sobrepõe a "${x}"`],
  [/^Move or archive its (\d+) part\(s\) first$/, (n) => `Mova ou arquive as ${n} peça(s) primeiro`],
  [/^It still has (-?\d+) in stock\. Adjust stock to 0 first$/, (n) => `Ainda tem ${n} em estoque. Ajuste o estoque para 0 primeiro`],
  [/^(.*) is too long$/, (x) => `${x}: texto longo demais`],
  [/^(.*) looks wrong$/, (x) => `${x}: valor parece errado`],
  [/^(.*) is required$/, (x) => `${x}: obrigatório`],
];
