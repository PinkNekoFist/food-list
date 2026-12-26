# Google 地圖設定

繁體中文 | [English](google-maps.en.md)

這是選用功能。預設的 OpenStreetMap 免費，也不需要金鑰。填入 Google 金鑰後，網頁會改用 Google 地圖，並顯示 Google 的店家照片和評論。

> [!WARNING]
> 網頁上的金鑰任何人都看得到。請先完成下面所有的限制，再把金鑰放進 `config.js`，否則可能會被盜用並產生費用。

## 設定步驟

1. 在 [Google Cloud](https://console.cloud.google.com/) 建立專案，並設定付款帳戶。
2. 啟用「Maps JavaScript API」和「Places UI Kit」。
3. 建立 API 金鑰。
4. 把金鑰限制為只能在 `https://<帳號>.github.io/*` 使用。
5. 把金鑰限制為只能使用第 2 步的兩項服務。
6. 替兩項服務設定每日用量上限，例如各 300 次，並確認已經生效。
7. 把金鑰填進 `config.js` 的 `googleMapsKey`。

預算提醒只會寄信通知，不會停止扣款。真正能擋住用量的是第 6 步的每日上限。

## 用量

| 動作               | 用量          |
| ------------------ | ------------- |
| 打開一次網頁       | 地圖 1 次     |
| 清單捲到一家新的店 | 店家資料 1 次 |
| 點開一家新的資訊卡 | 店家資料 1 次 |

把 `googleListPhotos` 設成 `false`，清單就不會使用店家資料的額度。

2026 年 12 月時，兩項服務每月各有 10,000 次免費。最新價格以 [Google 價目表](https://developers.google.com/maps/billing-and-pricing/pricing)為準。

## 常見問題

### 金鑰無效或額度用完會怎樣？

地圖會改用 OpenStreetMap，或店家資訊改為顯示 `places.json` 裡的資料。
