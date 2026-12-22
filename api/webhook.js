export default async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).send("Magnit Hunter is running");
  }

  if (req.method !== "POST") {
    return res.status(405).send("Method Not Allowed");
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    return res.status(500).send("Bot token is not configured");
  }

  try {
    const message = req.body?.message;
    const chatId = message?.chat?.id;
    const text = message?.text || "";

    if (!chatId) {
      return res.status(200).send("OK");
    }

    let reply;

    if (text === "/start") {
      reply =
        "Привет! Я Магнит Хантер 🛒\n\n" +
        "Я буду искать товары в Магните за 1 ₽ " +
        "и со скидкой от 70%.\n\n" +
        "Мониторинг магазинов пока настраивается.";
    } else {
      reply = "Я на связи! Скоро начну отслеживать акции Магнита.";
    }

    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: reply
      })
    });

    return res.status(200).send("OK");
  } catch (error) {
    console.error(error);
    return res.status(500).send("Internal error");
  }
}
