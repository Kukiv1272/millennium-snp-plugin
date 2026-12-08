// Окно входа в Steam для плагина: старая интерактивная логика бота
// (меню: QR-код в консоли / логин-пароль с Steam Guard). Открывается кнопкой
// в настройках или бэкендом при старте Steam, если токена нет.
import { interactiveLogin } from "../src/steam.js";

console.log("=== Вход в Steam для плагина Steam Now Playing ===\n");

interactiveLogin()
  .then(() => {
    console.log("\nТокен сохранён — это окно можно закрыть.");
    console.log("Вернись в настройки плагина в Steam.");
    setTimeout(() => process.exit(0), 10000);
  })
  .catch((e) => {
    console.error("\nОшибка входа:", e.message);
    console.log("Окно останется открытым — закрой его и попробуй снова.");
    // держим окно открытым, чтобы сообщение не пропало
    setInterval(() => {}, 60000);
  });
