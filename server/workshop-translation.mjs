export async function translateWorkshopComment(apiKey, comment) {
  const response = await fetch('https://translation.googleapis.com/language/translate/v2', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey},
    body: JSON.stringify({
      q: comment.text,
      source: comment.language,
      target: comment.language === 'ps' ? 'ru' : 'ps',
      format: 'text',
    }),
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw Error('Перевод временно недоступен');
  return (await response.json()).data?.translations?.[0]?.translatedText;
}
