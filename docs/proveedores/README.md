# Documentación por fabricante

Un fichero por fabricante con campos extraídos, fórmula de CB y muestra real.

| Fabricante | Fichero | CB dígitos | num_bobina dígitos | Estado |
|---|---|---|---|---|
| Sappi | [sappi.md](sappi.md) | 12 (IFRA) | 14 (reconstruido) | Validado |
| Burgo Sarego | [burgo_sarego.md](burgo_sarego.md) | 12 | 8 | Validado |
| Burgo Ardennes | [burgo_ardennes.md](burgo_ardennes.md) | 12 | 8 | Validado |
| Norske Skog | [norske_skog.md](norske_skog.md) | 16 (=num_bobina) | 16 | Validado |
| Holmen | [holmen.md](holmen.md) | 16 (prefijo 12 + 4 int.) | 8 | CB pendiente almacén |
| Stora Enso | [stora_enso.md](stora_enso.md) | 16 (prefijo 12 + 4 int.) | 8 | CB pendiente almacén |
| Smurfit Westrock | [smurfit_westrock.md](smurfit_westrock.md) | 16 (=num_bobina) | 16 | Validado |
| UPM | [upm.md](upm.md) | 16 (prefijo 12 + 4 int.) | 8 | CB pendiente almacén |
| Perlen Papier | [perlen_papier.md](perlen_papier.md) | 10 (=num_bobina) | 10 | Validado |
| Arctic Paper Grycksbo | [arctic_paper_grycksbo.md](arctic_paper_grycksbo.md) | 14 (=num_bobina) | 14 | Validado |
| Arctic Paper Kostrzyn | [arctic_paper_kostrzyn.md](arctic_paper_kostrzyn.md) | 9 (=num_bobina) | 9 | CB sin validar |
| Steinbeis Papier | [steinbeis.md](steinbeis.md) | 14 (=num_bobina) | 14 | CB sin validar |
| Lecta / Cartiere del Garda ("GARDA CARTIERE") | [lecta.md](lecta.md) | 14 (=num_bobina, columna Bulto) | 14 | CB sin validar en almacén |
| Papelera del Oria | [oria.md](oria.md) | 20 (fórmula especial) | variable | En desarrollo |
| Papelera Guipuzcoana Zicuñaga | [zicunaga.md](zicunaga.md) | 8 ("0"+ref 7 díg.) | 7 | Validado |

## Patrón de CB por longitud

| Dígitos CB | Fabricantes |
|---|---|
| 8 | Zicuñaga |
| 9 | Arctic Kostrzyn |
| 10 | Perlen Papier |
| 12 | Burgo Sarego, Burgo Ardennes, Sappi (IFRA) |
| 14 | Arctic Grycksbo, Steinbeis, Lecta |
| 16 | Norske Skog, Smurfit Westrock, Holmen\*, Stora Enso\*, UPM\* |
| 20 | Oria (caso especial) |

\* Los últimos 4 dígitos son internos del proveedor, no figuran en el albarán.
