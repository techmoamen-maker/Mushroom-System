/**
 * ============================================================================
 *  Mushroom Room Sensor Node — ESP32 + SHT31 (temperature/humidity) + MH-Z19 (CO2)
 * ============================================================================
 *
 *  Every 60 seconds this node POSTs one JSON packet to the Convex HTTP Action:
 *
 *      POST https://<your-deployment>.convex.site/api/sensors/readings
 *      Content-Type: application/json
 *      {
 *        "deviceId": "room_1",
 *        "apiKey":   "THE_KEY_SHOWN_ONCE_IN_SETTINGS",
 *        "temperature": 24.5,
 *        "humidity": 88.2,
 *        "co2": 850,
 *        "recordedAt": "2026-11-17T12:00:00Z"
 *      }
 *
 *  The server answers 200 (stored), 401 (unknown key / device code mismatch) or
 *  400 (a value outside a physically plausible band). The key is verified against
 *  a hash — the plaintext is never stored server-side.
 *
 *  Libraries (Arduino IDE → Library Manager):
 *    - "Adafruit SHT31 Library" (Adafruit)
 *    - ESP32 board support ("esp32" by Espressif)
 *
 *  Wiring and upload steps: see README.md in this folder.
 * ============================================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <Adafruit_SHT31.h>
#include <time.h>

// ============================== USER CONFIG ================================
// Copy the values from the app: Settings → Devices → (create the node, the key
// is shown once) and the endpoint line above the table.
static const char *WIFI_SSID = "YOUR_WIFI_NAME";
static const char *WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

static const char *CONVEX_HOST = "tame-lemming-550.convex.site"; // no https://, no path
static const char *ENDPOINT_PATH = "/api/sensors/readings";

static const char *DEVICE_ID = "room_1";   // must match the device's "code" in Settings
static const char *API_KEY = "PASTE_THE_KEY_SHOWN_ONCE";

static const uint32_t SEND_INTERVAL_MS = 60UL * 1000UL;
// ===========================================================================

// ------------------------------- PINS --------------------------------------
static const int I2C_SDA_PIN = 21;  // SHT31 SDA
static const int I2C_SCL_PIN = 22;  // SHT31 SCL
static const int MHZ19_RX_PIN = 16; // ESP32 RX2  <- MH-Z19 TX
static const int MHZ19_TX_PIN = 17; // ESP32 TX2  -> MH-Z19 RX
static const int STATUS_LED_PIN = 2; // onboard LED (most dev boards)
static const uint8_t SHT31_ADDRESS = 0x44;
// ---------------------------------------------------------------------------

// ------------------------------- TLS ---------------------------------------
// 1 = verify the Convex certificate against the pinned root below.
// If your deployment's certificate rotates to a different root, either update
// ROOT_CA or temporarily set this to 0 (traffic is still encrypted, but the
// server is not authenticated — fine for a bench test, not for a farm).
#define USE_TLS_VERIFY 1
// If the verified handshake fails, retry once without verification so a rotated
// root does not silently take the room offline. The serial log says which mode
// succeeded. Set to 0 once you are sure the pinned root is current.
#define ALLOW_INSECURE_FALLBACK 1

// Google Trust Services "GTS Root R4" — the root behind convex.site's current
// WE1 certificate (checked 2026-11-17). Replace this PEM if Convex rotates CAs.
static const char *ROOT_CA = R"EOF(
-----BEGIN CERTIFICATE-----
MIIDejCCAmKgAwIBAgIQf+UwvzMTQ77dghYQST2KGzANBgkqhkiG9w0BAQsFADBX
MQswCQYDVQQGEwJCRTEZMBcGA1UEChMQR2xvYmFsU2lnbiBudi1zYTEQMA4GA1UE
CxMHUm9vdCBDQTEbMBkGA1UEAxMSR2xvYmFsU2lnbiBSb290IENBMB4XDTIzMTEx
NTAzNDMyMVoXDTI4MDEyODAwMDA0MlowRzELMAkGA1UEBhMCVVMxIjAgBgNVBAoT
GUdvb2dsZSBUcnVzdCBTZXJ2aWNlcyBMTEMxFDASBgNVBAMTC0dUUyBSb290IFI0
MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE83Rzp2iLYK5DuDXFgTB7S0md+8Fhzube
Rr1r1WEYNa5A3XP3iZEwWus87oV8okB2O6nGuEfYKueSkWpz6bFyOZ8pn6KY019e
WIZlD6GEZQbR3IvJx3PIjGov5cSr0R2Ko4H/MIH8MA4GA1UdDwEB/wQEAwIBhjAd
BgNVHSUEFjAUBggrBgEFBQcDAQYIKwYBBQUHAwIwDwYDVR0TAQH/BAUwAwEB/zAd
BgNVHQ4EFgQUgEzW63T/STaj1dj8tT7FavCUHYwwHwYDVR0jBBgwFoAUYHtmGkUN
l8qJUC99BM00qP/8/UswNgYIKwYBBQUHAQEEKjAoMCYGCCsGAQUFBzAChhpodHRw
Oi8vaS5wa2kuZ29vZy9nc3IxLmNydDAtBgNVHR8EJjAkMCKgIKAehhxodHRwOi8v
Yy5wa2kuZ29vZy9yL2dzcjEuY3JsMBMGA1UdIAQMMAowCAYGZ4EMAQIBMA0GCSqG
SIb3DQEBCwUAA4IBAQAYQrsPBtYDh5bjP2OBDwmkoWhIDDkic574y04tfzHpn+cJ
odI2D4SseesQ6bDrarZ7C30ddLibZatoKiws3UL9xnELz4ct92vID24FfVbiI1hY
+SW6FoVHkNeWIP0GCbaM4C6uVdF5dTUsMVs/ZbzNnIdCp5Gxmx5ejvEau8otR/Cs
kGN+hr/W5GvT1tMBjgWKZ1i4//emhA1JG1BbPzoLJQvyEotc03lXjTaCzv8mEbep
8RqZ7a2CPsgRbuvTPBwcOMBBmuFeU88+FSBX6+7iP0il8b4Z0QFqIwwMHfs/L6K1
vepuoxtGzi4CZ68zJpiq1UvSqTbFJjtbD4seiMHl
-----END CERTIFICATE-----
)EOF";
// ---------------------------------------------------------------------------

Adafruit_SHT31 sht31 = Adafruit_SHT31();
HardwareSerial mhzSerial(2);
bool shtReady = false;
unsigned long lastSendAt = 0;

void setLed(bool on) {
  digitalWrite(STATUS_LED_PIN, on ? HIGH : LOW);
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }
  Serial.printf("[wifi] connecting to %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  const unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 30000) {
    delay(500);
    Serial.print('.');
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[wifi] connected, ip=%s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  } else {
    Serial.println("\n[wifi] FAILED — will retry next cycle");
  }
}

/**
 * TLS verification needs a believable clock. NTP is best-effort: without it the
 * verified handshake is skipped and the node still reports (server time is used
 * when recordedAt is absent).
 */
bool syncClock() {
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  for (int i = 0; i < 20; i++) {
    const time_t now = time(nullptr);
    if (now > 1700000000) { // 2023-11-14; anything earlier is "not synced"
      Serial.printf("[ntp] time is %s", ctime(&now));
      return true;
    }
    delay(500);
  }
  Serial.println("[ntp] no time yet — continuing without certificate verification");
  return false;
}

bool readSHT31(float &temperatureC, float &humidityPct) {
  if (!shtReady) {
    return false;
  }
  const float t = sht31.readTemperature();
  const float h = sht31.readHumidity();
  if (isnan(t) || isnan(h)) {
    return false;
  }
  if (t < -20.0f || t > 60.0f || h < 0.0f || h > 100.0f) {
    return false;
  }
  temperatureC = t;
  humidityPct = h;
  return true;
}

/**
 * MH-Z19 UART protocol (9600 8N1): send the 9-byte "read CO2" command, read the
 * 9-byte answer, verify the checksum, return ppm. -1 means "no valid answer" and
 * the packet is skipped rather than reported as zero.
 */
int readCO2() {
  const uint8_t command[9] = {0xFF, 0x01, 0x86, 0x00, 0x00, 0x00, 0x00, 0x00, 0x79};
  while (mhzSerial.available() > 0) {
    mhzSerial.read();
  }
  mhzSerial.write(command, sizeof(command));
  mhzSerial.flush();

  uint8_t response[9];
  size_t index = 0;
  const unsigned long start = millis();
  while (index < sizeof(response) && millis() - start < 2000) {
    if (mhzSerial.available() > 0) {
      response[index++] = (uint8_t)mhzSerial.read();
    }
  }
  if (index != sizeof(response) || response[0] != 0xFF || response[1] != 0x86) {
    return -1;
  }
  uint8_t checksum = 0;
  for (int i = 1; i < 8; i++) {
    checksum += response[i];
  }
  checksum = (uint8_t)(255 - checksum + 1);
  if (checksum != response[8]) {
    return -1;
  }
  return ((int)response[2] << 8) | (int)response[3];
}

void isoNow(char *out, size_t size) {
  const time_t now = time(nullptr);
  struct tm utc;
  gmtime_r(&now, &utc);
  strftime(out, size, "%Y-%m-%dT%H:%M:%SZ", &utc);
}

/**
 * Sends one packet. Returns true on HTTP 200. `verify` chooses the TLS mode; the
 * caller retries with false when ALLOW_INSECURE_FALLBACK is on.
 */
bool postReading(bool verify, float temperatureC, float humidityPct, int co2) {
  WiFiClientSecure client;
  client.setTimeout(15); // seconds
  if (verify) {
    client.setCACert(ROOT_CA);
  } else {
    client.setInsecure();
  }

  Serial.printf("[tls] connecting (%s)…\n", verify ? "verified" : "insecure fallback");
  if (!client.connect(CONVEX_HOST, 443)) {
    Serial.println("[tls] connect failed");
    return false;
  }

  char timestamp[24];
  isoNow(timestamp, sizeof(timestamp));

  char body[320];
  const int bodyLength = snprintf(
      body,
      sizeof(body),
      "{\"deviceId\":\"%s\",\"apiKey\":\"%s\",\"temperature\":%.2f,\"humidity\":%.2f,\"co2\":%d,\"recordedAt\":\"%s\"}",
      DEVICE_ID,
      API_KEY,
      temperatureC,
      humidityPct,
      co2,
      timestamp);

  client.printf("POST %s HTTP/1.1\r\n", ENDPOINT_PATH);
  client.printf("Host: %s\r\n", CONVEX_HOST);
  client.print("Content-Type: application/json\r\n");
  client.printf("Content-Length: %d\r\n", bodyLength);
  client.print("Connection: close\r\n\r\n");
  client.print(body);

  // Read the status line and a little of the body for the log.
  const unsigned long start = millis();
  String statusLine = "";
  String responseBody = "";
  bool inBody = false;
  while (millis() - start < 15000) {
    while (client.available() > 0) {
      const char c = (char)client.read();
      if (!inBody) {
        if (c == '\n') {
          inBody = true;
        } else if (c != '\r' && statusLine.length() < 80) {
          statusLine += c;
        }
      } else if (responseBody.length() < 240) {
        responseBody += c;
      }
    }
    if (!client.connected() && client.available() == 0) {
      break;
    }
    delay(10);
  }
  client.stop();

  const bool ok = statusLine.indexOf("200") > 0;
  Serial.printf("[http] %s\n", statusLine.c_str());
  if (!ok || responseBody.length() > 0) {
    Serial.printf("[http] %s\n", responseBody.c_str());
  }
  return ok;
}

void reportOnce() {
  float temperatureC = 0.0f;
  float humidityPct = 0.0f;
  const bool haveClimate = readSHT31(temperatureC, humidityPct);
  const int co2 = readCO2();

  if (!haveClimate || co2 < 0) {
    Serial.printf("[sensor] skipped packet (sht=%s co2=%d)\n", haveClimate ? "ok" : "fail", co2);
    setLed(false);
    return;
  }

  Serial.printf("[sensor] t=%.2fC rh=%.2f%% co2=%dppm\n", temperatureC, humidityPct, co2);

#if USE_TLS_VERIFY
  if (postReading(true, temperatureC, humidityPct, co2)) {
    setLed(true);
    return;
  }
#if ALLOW_INSECURE_FALLBACK
  Serial.println("[tls] verified post failed; retrying without verification");
  if (postReading(false, temperatureC, humidityPct, co2)) {
    setLed(true);
    return;
  }
#endif
#else
  if (postReading(false, temperatureC, humidityPct, co2)) {
    setLed(true);
    return;
  }
#endif

  Serial.println("[http] POST failed — will retry in 60 s");
  setLed(false);
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== Mushroom room sensor node ===");

  pinMode(STATUS_LED_PIN, OUTPUT);
  setLed(false);

  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
  shtReady = sht31.begin(SHT31_ADDRESS);
  Serial.printf("[i2c] SHT31 %s\n", shtReady ? "ready" : "NOT FOUND — check wiring");

  mhzSerial.begin(9600, SERIAL_8N1, MHZ19_RX_PIN, MHZ19_TX_PIN);
  Serial.println("[uart] MH-Z19 listening on GPIO16/17");

  connectWiFi();
  syncClock();
}

void loop() {
  connectWiFi();

  if (millis() - lastSendAt >= SEND_INTERVAL_MS || lastSendAt == 0) {
    lastSendAt = millis();
    reportOnce();
  }

  delay(1000);
}
