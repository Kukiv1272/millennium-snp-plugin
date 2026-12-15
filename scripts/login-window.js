// Окно входа в Steam для плагина: старая интерактивная логика бота
// (меню: QR-код в консоли / логин-пароль с Steam Guard). Открывается кнопкой
// в настройках или бэкендом при старте Steam, если токена нет.
import { interactiveLogin } from "../src/steam.js";
import { setLanguage, t } from "../src/i18n.js";

setLanguage(process.env.SNP_LANG);

console.log(`${t("login_window_title")}\n`);

interactiveLogin()
  .then(() => {
    console.log(`\n${t("login_window_ok")}`);
    console.log(t("login_window_back"));
    setTimeout(() => process.exit(0), 10000);
  })
  .catch((e) => {
    console.error(`\n${t("login_window_error")}`, e.message);
    console.log(t("login_window_kept"));
    // держим окно открытым, чтобы сообщение не пропало
    setInterval(() => {}, 60000);
  });
