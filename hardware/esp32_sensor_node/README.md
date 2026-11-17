# ESP32 mushroom-room sensor node

One ESP32 per growing room, reading **temperature + relative humidity** (SHT31) and
**CO₂** (MH-Z19), and POSTing a JSON packet to the Convex HTTP Action every 60 seconds.

```
SHT31 ──I²C──┐
             ├── ESP32 ──WiFi/TLS──> https://<deployment>.convex.site/api/sensors/readings
MH-Z19 ─UART─┘
```

## 1. Register the node in the app

1. Open **الإعدادات → الأجهزة** (Settings → Devices).
2. Press **+ جهاز** and fill in:
   - **اسم الجهاز** — a human name (`حساس صوبة 1`).
   - **كود الجهاز** — the payload `deviceId`, for example `room_1`. Use only
     letters, digits, `_ - . :` (2–40 characters). It must be unique.
   - **الصوبة** — the room this node belongs to.
3. Save. The **API key is shown once** — copy it now. If you lose it, rotate the key
   and update the firmware.
4. The card also shows the exact endpoint:
   `https://<deployment>.convex.site/api/sensors/readings`.

> The server needs `DEVICE_KEY_PEPPER` configured on the Convex deployment
> (`npx convex env set DEVICE_KEY_PEPPER <32+ random hex>`), otherwise device
> creation and ingest are refused with an internal error. If your farm already has
> devices, the pepper is already set.

## 2. Wiring

### SHT31 (temperature + humidity, I²C)

| SHT31 pin | ESP32 pin | Notes |
|---|---|---|
| VIN | 3V3 | **3.3 V**, not 5 V |
| GND | GND | common ground |
| SDA | GPIO 21 | I²C data |
| SCL | GPIO 22 | I²C clock |

Most SHT31 breakout boards include the 10 kΩ pull-ups. If yours does not, add
10 kΩ from SDA→3V3 and SCL→3V3.

### MH-Z19 (CO₂, UART)

| MH-Z19 pin | ESP32 pin | Notes |
|---|---|---|
| VIN / 5V | 5V (VIN) | **5 V**; the sensor draws up to ~150 mA peaks |
| GND | GND | common ground with the ESP32 |
| TX | GPIO 16 | ESP32 `RX2` |
| RX | GPIO 17 | ESP32 `TX2` |

Do **not** power MH-Z19 from 3V3 — it will not work reliably. Power the board from
USB or a 5 V supply that can deliver at least 500 mA.

Optional: the onboard LED (GPIO 2) is solid after a successful POST and off after
a failed one, so you can see the node's health without a serial console.

## 3. Upload with the Arduino IDE

1. Install **Arduino IDE 2.x**.
2. **File → Preferences → Additional boards manager URLs** add:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. **Tools → Board → Boards Manager** → install **esp32 by Espressif Systems**.
4. **Tools → Manage Libraries** → install **Adafruit SHT31 Library** (accept the
   Adafruit BusIO dependency if prompted).
5. Open `sensor_node.ino`.
6. Edit the block marked **USER CONFIG** at the top:
   - `WIFI_SSID`, `WIFI_PASSWORD`
   - `CONVEX_HOST` — your deployment host **without** `https://` or a path,
     e.g. `tame-lemming-550.convex.site`
   - `DEVICE_ID` — the **كود الجهاز** from step 1 (`room_1`)
   - `API_KEY` — the key shown once in the app
7. Select **Tools → Board → ESP32 Dev Module** (or your board), the correct port,
   and **Upload Speed 115200**.
8. Open **Tools → Serial Monitor** at **115200 baud**. You should see:

```
=== Mushroom room sensor node ===
[i2c] SHT31 ready
[uart] MH-Z19 listening on GPIO16/17
[wifi] connected, ip=192.168.1.42 rssi=-61
[ntp] time is Tue Nov 17 12:00:00 2026
[sensor] t=24.51C rh=88.20% co2=850ppm
[tls] connecting (verified)…
[http] HTTP/1.1 200 OK
```

The first MH-Z19 reading can take up to 3 minutes after power-on (preheat). The
node simply skips the packet until the sensor answers.

## 4. TLS notes (important)

Convex serves `*.convex.site` through Cloudflare with a **Google Trust Services
WE1** certificate. The firmware pins the **GTS Root R4** root, so the connection is
encrypted *and* authenticated.

- `USE_TLS_VERIFY 1` is the default.
- `ALLOW_INSECURE_FALLBACK 1` means: if the pinned handshake fails (for example
  Convex rotates to a different CA), the node retries once with encryption but
  without verification, and logs exactly that. This keeps the room reporting; set
  the fallback to `0` once you have updated `ROOT_CA`.
- Certificate verification needs a correct clock. The firmware syncs NTP first;
  if NTP is blocked by the farm's network, it skips verification for that boot.
- To update the root: fetch the chain with
  `openssl s_client -connect <deployment>.convex.site:443 -showcerts` and replace
  the `ROOT_CA` PEM with the last certificate in the chain.

## 5. Test without hardware

The simulator sends the same packet shape from your computer:

```bash
# from the repository root
CONVEX_SITE_URL=https://<deployment>.convex.site \
DEVICE_ID=room_1 \
API_KEY=<the key shown once> \
node hardware/simulate_sensor.mjs
```

It prints each response and turns the room card green on the **البيئة الحية**
screen. Options:

```bash
node hardware/simulate_sensor.mjs --once        # one packet, then exit
node hardware/simulate_sensor.mjs --interval 5  # every 5 seconds
node hardware/simulate_sensor.mjs --stage pinning
```

`--stage` changes the realistic baseline: `spawn_run` (warm, humid, high CO₂),
`casing`, `pinning` and `cropping`. A random ~8 % of packets spike one metric so
you can watch the alert state flip.

## 6. Troubleshooting

| Symptom | Check |
|---|---|
| `HTTP/1.1 401` | `DEVICE_ID` does not match the device's **كود الجهاز**, or `API_KEY` is wrong/rotated. |
| `HTTP/1.1 400` | A value is outside the physical band (-20…60 °C, 0…100 %, 0…20 000 ppm) or the JSON is malformed. |
| `HTTP/1.1 500` with `DEVICE_KEY_PEPPER` | Set the pepper on the Convex deployment. |
| `SHT31 NOT FOUND` | Wiring/address. Try `sht31.begin(0x45)` if your board's ADDR pin is high. |
| CO₂ always `-1` | MH-Z19 TX/RX are crossed, the sensor needs 5 V, or it is still preheating (up to 3 min). |
| TLS `connect failed` | Network blocks 443, the pinned root rotated, or the clock is wrong. Watch the serial log for the fallback line. |
| Nothing on the live screen | The node must be **active** in Settings, the room must exist, and the packet must return 200. |

## 7. Packet reference

```json
{
  "deviceId": "room_1",
  "apiKey": "XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  "temperature": 24.5,
  "humidity": 88.2,
  "co2": 850,
  "recordedAt": "2026-11-17T12:00:00Z"
}
```

- `recordedAt` is optional; omit it to let the server timestamp the packet.
- A timestamp more than 10 minutes away from server time is stored with quality
  `suspect` instead of `ok`.
- One packet becomes three readings (`air_temp`, `humidity`, `co2`) in the farm's
  existing telemetry table, so the room chart, alerts and 24 h/7 d history all work
  with no extra plumbing.
