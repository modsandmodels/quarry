/** Helps image models that misread short Italian descriptions. Nothing is translated and no other model is involved. */

const IT = new Set(`il lo la i gli le un uno una di del dello della dei degli delle da dal dalla dai al allo alla ai agli alle nel nello nella nei nelle sul sullo sulla sui sulle con per tra fra che e è ed o sono mentre sotto sopra dentro davanti dietro accanto vicino
 suo sua suoi due tre quattro cinque molto molti in stile foto disegno ritratto cane mare sole notte ponte fiore neve pesce leone pane verde marrone arancione grande felice torre volpe elefante serpente nave luce cuore bosco`.split(/\s+/));
const EN = new Set(`the an of on at with and or is are to from by for near under over inside behind beside while his her its their two three four five in style photo picture drawing portrait into onto during through`.split(/\s+/));

/** Whether a description is in Italian. In doubt, no: the text then goes as it is. */
export function isItalian(text: string): boolean {
  const words = text.toLowerCase().replace(/["“«][^"”»]*["”»]/g, " ").match(/\p{L}+/gu) ?? [];
  let score = 0;
  for (const w of words) {
    const it = IT.has(w), en = EN.has(w);
    if (it !== en) score += it ? 2 : -2;
    else if (!it && w.length > 2) score += /[aoiuàèéìòù]$/.test(w) ? 1 : /[^e]$/.test(w) ? -1 : 0; // nearly every Italian word ends in a vowel; -e says nothing
  }
  return score >= Math.min(2, Math.max(1, words.length)); // one loanword, as in "a pizza", is not enough
}

/**
 * The description inside a longer Italian sentence. Measured on MiniMax-H3-Image: short Italian text alone was drawn
 * right 2 times out of 6, inside this sentence 27 out of 27. Quotation marks around it make the model write it instead.
 */
export function framed(prompt: string, model: { framed: boolean } | undefined): string {
  const text = prompt.trim();
  if (!model?.framed || !isItalian(text) || text.split(/\s+/).length > 40) return prompt;
  return `Immagine dettagliata di ${text.replace(/[\s.,;:]+$/, "")}. Il soggetto principale è ben visibile al centro della scena, intorno si vede tutto l’ambiente, con luce e colori coerenti con il momento descritto.`;
}
