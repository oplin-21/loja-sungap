/** Textos de compra das categorias da Loja Sungap (só fatos do cadastro dos produtos). */
export interface TextoCategoria {
  titulo: string;
  descricao: string;
  h1: string;
  intro: string;
  blocos: { titulo: string; texto: string }[];
  /** Página da Sungap para pedir este produto com logo. */
  personalizado?: string;
}

const TEXTOS: Record<string, TextoCategoria> = {
  'ombrelone-solasol': {
    personalizado: 'https://www.sungap.com.br/ombrelone-personalizado/',
    titulo: 'Ombrelone de Madeira 2,40 m e 3,00 m | Loja Sungap',
    descricao: 'Ombrelone Solasol de madeira com lona e proteção UV, com ou sem abas, em 2,40 m e 3,00 m. Direto da fábrica, com entrega em todo o Brasil.',
    h1: 'Ombrelone Solasol',
    intro: 'Ombrelones de madeira com haste central e cobertura em lona, para jardim, varanda, piscina, bar e restaurante.',
    blocos: [
      { titulo: 'Qual tamanho escolher', texto: 'O número do modelo é a abertura em centímetros: o 240 abre 2,40 m e o 300 abre 3,00 m. Meça a mesa e as cadeiras já afastadas e escolha uma cobertura que passe dessa área.' },
      { titulo: 'Com abas ou sem abas', texto: 'As abas são a faixa de tecido que desce na borda da cobertura. Elas ajudam a bloquear o sol mais baixo e dão acabamento. Sem abas, o visual fica mais limpo.' },
      { titulo: 'Base e uso', texto: 'A base é vendida separadamente. Escolha uma compatível com o tamanho do ombrelone e feche a cobertura sempre que houver vento forte ou temporal.' },
    ],
  },
  'guarda-sois': {
    personalizado: 'https://www.sungap.com.br/guarda-sol-personalizado/',
    titulo: 'Guarda-Sol Ultrafort 1,60 m e 2,00 m | Loja Sungap',
    descricao: 'Guarda-sol Ultrafort nos tamanhos 160 e 200, direto da fábrica Sungap. Escolha a cor, calcule o frete e receba em todo o Brasil.',
    h1: 'Guarda-sol',
    intro: 'Guarda-sóis Ultrafort para praia, piscina e quintal, nos tamanhos 160 e 200.',
    blocos: [
      { titulo: 'Qual tamanho escolher', texto: 'O Ultrafort 160 é o menor, mais prático de levar. O Ultrafort 200 cobre uma área maior, para quem quer mais sombra para cadeiras e bolsas.' },
      { titulo: 'Como deixar firme', texto: 'Na areia, enterre bem a haste e incline a cobertura contra o vento. No piso, use uma base com água ou areia. Em ventania, feche o guarda-sol.' },
    ],
  },
  'guarda-chuvas': {
    personalizado: 'https://www.sungap.com.br/guarda-chuva-personalizado/',
    titulo: 'Guarda-Chuva Grande 1,20 m, 1,40 m e 1,60 m | Loja Sungap',
    descricao: 'Guarda-chuva grande para uma ou duas pessoas, com cabo curvo automático ou cabo reto. Escolha a cor, calcule o frete e receba em todo o Brasil.',
    h1: 'Guarda-chuva',
    intro: 'Guarda-chuvas grandes, de cabo curvo com abertura automática ou de cabo reto anatômico.',
    blocos: [
      { titulo: 'Como ler o tamanho', texto: 'O número do modelo é medido pela curva da cobertura. De ponta a ponta, o MayPromo 120 tem 1,05 m, o Startpromo 140 tem 1,20 m, o Ultrafort 140 tem 1,30 m e o Ultrafort 160 tem 1,40 m.' },
      { titulo: 'Qual escolher', texto: 'O MayPromo 120 é leve, tem cabo curvo e abre com um botão. O Startpromo 140 também é leve, com cabo reto. O Ultrafort é mais robusto e cobre mais: bom para duas pessoas, portaria e campo.' },
      { titulo: 'Como conservar', texto: 'Deixe secar aberto antes de guardar. Limpe com pano úmido e sabão neutro.' },
    ],
  },
  base: {
    titulo: 'Base para Guarda-Sol e Ombrelone | Loja Sungap',
    descricao: 'Base para guarda-sol e ombrelone em PVC, para encher com água ou areia, e em metal de 20 kg. Compre direto da fábrica, com entrega no Brasil.',
    h1: 'Base para guarda-sol e ombrelone',
    intro: 'Bases em PVC, que recebem água ou areia, e base de metal de 20 kg.',
    blocos: [
      { titulo: 'PVC ou metal', texto: 'A base de PVC pesa 1,4 kg vazia e recebe 15 litros de água ou até 25 kg de areia. A Saturno, de metal, já vem com 20 kg e é mais baixa e discreta.' },
      { titulo: 'Antes de comprar', texto: 'A base de PVC aceita hastes de 16 a 36 mm de diâmetro. Meça a haste do seu guarda-sol ou ombrelone. Quanto maior a cobertura, mais peso a base precisa ter.' },
    ],
  },
  'cadeiras-de-praia': {
    titulo: 'Cadeira de Praia de Alumínio Reforçada | Loja Sungap',
    descricao: 'Cadeira de praia Sungap Dura+ de alumínio, nos modelos alta fixa e reclinável. Compre direto da fábrica, no Pix ou cartão, com entrega no Brasil.',
    h1: 'Cadeira de praia',
    intro: 'Cadeiras de praia para areia, piscina e camping, nos modelos alta fixa e reclinável.',
    blocos: [
      { titulo: 'Fixa ou reclinável', texto: 'A cadeira alta fixa facilita sentar e levantar. A reclinável permite mudar a posição do encosto para descansar.' },
      { titulo: 'Como conservar', texto: 'Depois da praia, passe água doce para tirar sal e areia, deixe secar aberta e guarde à sombra.' },
    ],
  },
};

export function textoCategoria(slug: string): TextoCategoria | null {
  return TEXTOS[slug] ?? null;
}
