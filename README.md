# ZDiTM Departures Card

[![HACS Custom](https://img.shields.io/badge/HACS-Custom-41BDF5.svg)](https://hacs.xyz)
[![Release](https://img.shields.io/github/v/release/GreatAnubis/zditm-departures-card)](https://github.com/GreatAnubis/zditm-departures-card/releases)

Karta Lovelace dla Home Assistant pokazująca **odjazdy autobusów i tramwajów ZDiTM Szczecin na żywo** —
za ile minut następny i kilka kolejnych, z kolorami wg typu linii.
Dane: [ZDiTM Szczecin API](https://www.zditm.szczecin.pl) (CC0).

![Podgląd karty](images/screenshot.jpg)

## Funkcje

- ⏱️ Odjazdy na żywo (GPS): „za X min" / „teraz", z fallbackiem na rozkład
- 🔄 Czas przełącza się automatycznie między godziną a „za ile minut"
- 🟢 Kolory plakietek wg typu linii (tramwaj / autobus / pośpieszny / nocny / zastępczy)
- 🔎 Wyszukiwarka przystanku w edytorze z podglądem kierunku na żywo
- 🗺️ Wybór przystanku na interaktywnej mapie (edytor karty)
- 🎯 **Dojazd do celu**: odjazdy z przystanków w pobliżu, które jadą bezpośrednio do wybranego miejsca
- 🎛️ Filtr linii i kierunku, tryby `list` / `compact`, konfigurowalne odświeżanie
- 🔌 Tryb integracji HA: czyta z encji [hass-zditm-szczecin](https://github.com/GreatAnubis/hass-zditm-szczecin) (`entity:`) — jedno źródło danych
- 🎨 Dopasowuje się do motywu Home Assistant

## Instalacja (HACS)

1. HACS → Frontend → menu (⋮) → **Custom repositories** → dodaj URL repo, typ **Dashboard/Plugin**.
2. Zainstaluj „ZDiTM Departures Card".
3. (Jeśli nie doda się samo) Ustawienia → Dashboardy → Zasoby → dodaj
   `/hacsfiles/zditm-departures-card/zditm-departures-card.js` jako **JavaScript Module**.

## Konfiguracja

Dodaj kartę przez UI („Dodaj kartę" → ZDiTM Departures) lub w YAML:

```yaml
type: custom:zditm-departures-card
stop: "10111"        # numer słupka (wyszukasz w edytorze po nazwie)
lines: [75, 521]     # opcjonalnie: filtr linii (puste = wszystkie)
mode: list           # list | compact
count: 3             # ile odjazdów (tryb list)
```

### Dojazd do celu

Chcesz jechać np. do Areny i masz w pobliżu kilka przystanków? Karta pokaże jedną listę odjazdów, które
jadą tam **bez przesiadki**, razem z nazwą przystanku i odległością:

```yaml
type: custom:zditm-departures-card
to: "37531"          # dowolny słupek celu (tu: Arena Szczecin)
from: zone.home      # strefa Home Assistant, od której liczymy
radius: 300          # promień w metrach
```

- Pola **„Skąd”** (strefy Home Assistant, gdy jest więcej niż jedna) i **„Dokąd?”** na karcie pozwalają zmienić trasę
  bez edycji pulpitu. Wybór zapamiętuje się na danym urządzeniu, a ✕ przywraca cel z ustawień.
  `to: ""` to karta bez celu domyślnego, `search: false` ukrywa oba pola.
- Odległość jest liczona w linii prostej, dojście może być dłuższe.
- Ta sama linia i kierunek pojawia się raz, z najbliższego przystanku (karta sprawdza najwyżej 10 przystanków).
- Widać tylko najbliższe odjazdy z tablic. Planowania na konkretną godzinę i przesiadek nie ma.
- Przy objeździe kurs z kierunkiem spoza rozkładu może nie zostać pokazany.
- Trasy linii pochodzą z rozkładu GTFS ZDiTM, przetwarzanego raz dziennie w tym repozytorium.
  Położenie strefy nie opuszcza przeglądarki.

### Tryb integracji Home Assistant (encje)

Jeśli masz zainstalowaną integrację [hass-zditm-szczecin](https://github.com/GreatAnubis/hass-zditm-szczecin),
karta może czytać dane z encji sensora „następny odjazd" zamiast odpytywać API bezpośrednio
(jedno źródło danych, mniej zapytań). Podaj `entity` zamiast `stop` — cała reszta funkcji
(`mode`, `count`, `lines`, `directions`, przełączanie czasu, kolory) działa tak samo:

```yaml
type: custom:zditm-departures-card
entity: sensor.brama_portowa_nastepny_odjazd
mode: list
count: 3             # 1, 2, 3 … lub duża wartość, aby pokazać wszystkie
```

| Pole | Domyślnie | Opis |
|------|-----------|------|
| `stop` | — (wymagane, jeśli brak `entity` i `to`) | Numer słupka (tryb API) |
| `entity` | — (wymagane, jeśli brak `stop` i `to`) | Encja sensora integracji (tryb HA) |
| `to` | — | Numer słupka celu (tryb „Dojazd do celu”) |
| `from` | `zone.home` | Domyślna strefa startowa (tylko z `to`) |
| `search` | `true` | Pola „Skąd” i „Dokąd?” na karcie (tylko z `to`) |
| `radius` | `300` | Promień w metrach (tylko z `to`) |
| `title` | nazwa z API | Nagłówek karty |
| `lines` | wszystkie | Filtr linii |
| `directions` | wszystkie | Filtr kierunku (fragment nazwy) |
| `mode` | `list` | `list` lub `compact` |
| `count` | `3` | Liczba odjazdów (tryb list) |
| `refresh` | `30` | Sekundy między odświeżeniami (min 20; tryby `stop` i `to`) |
| `show_header` | `true` | Pokaż nagłówek |
| `tram_lines` | 1–11 | Nadpisanie klasyfikacji tramwaj/autobus |
| `flip_clock_secs` | `10` | Ile sekund pokazywać godzinę przy przełączaniu |
| `flip_rel_secs` | `5` | Ile sekund pokazywać „za X min" przy przełączaniu |

## Kolory linii

Kolor plakietki wynika z typu linii pobranego z API ZDiTM (`/lines`):

- 🟢 tramwaj (1–11)
- 🔵 autobus zwykły
- 🔴 pośpieszny (A, B, C)
- ⬛ nocny (5xx)
- 🟠 zastępczy (8xx)

Czas każdego odjazdu przełącza się automatycznie między godziną a „za ile minut".
