# Cielo del globo

Lo sfondo del globo in Statistiche. Si sceglie in Impostazioni › Rotate App › Aspetto, oppure con il pulsante ✦ sul globo.

| File | Cosa contiene | Fonte | Licenza |
|---|---|---|---|
| `stars.bin` | 41.411 stelle fino alla magnitudine 8: posizione (J2000), magnitudine e indice di colore B-V | XHIP: An Extended Hipparcos Compilation (Anderson E., Francis C., 2012, VizieR V/137D), dal file `stars.8.json` di [d3-celestial](https://github.com/ofrohn/d3-celestial) © 2015 Olaf Frohn | BSD 3-Clause (testo qui sotto) |
| `a.webp` | Via Lattea tenue: densità delle stelle senza le singole stelle, 2048×1024 in ascensione retta e declinazione | Tycho Catalog Skymap, Version 2.0, NASA/Goddard Space Flight Center Scientific Visualization Studio (svs.gsfc.nasa.gov/3572), dal pacchetto CesiumJS | Materiale NASA: uso libero, con credito alla NASA e senza che la NASA approvi Rotate |
| `b.webp` | Via Lattea a colori, come in una foto: la stessa mappa NASA con bulbo, polveri, nebulose e Nubi di Magellano aggiunti a mano per Rotate | Come sopra | Come sopra |
| `c.webp` | Nebulose colorate generate per Rotate (rumore procedurale, non è il cielo vero) | Rotate | Come il resto di Rotate |
| `thumbs.webp` | Anteprime dei tre stili per le Impostazioni | Schermate di Rotate | Come il resto di Rotate |

Formato di `stars.bin` (little-endian): `RSK1`, numero di stelle *n* (uint32), poi *n* ascensioni rette (uint16, giro completo = 65536), *n* declinazioni (int16, ±90° = ±32767), *n* magnitudini (uint8, (m+2)×25) e *n* indici B-V (uint8, (B-V+0,5)×100). Le stelle sono in ordine di luminosità.

La Terra di notte (`img/earth-night.webp`) è della NASA Earth Observatory (pubblico dominio).

## Licenza di d3-celestial (BSD 3-Clause)

Copyright (c) 2015, Olaf Frohn
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
