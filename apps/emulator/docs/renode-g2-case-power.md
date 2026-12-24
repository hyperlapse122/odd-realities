# G2 case power in Renode

The case lifecycle drives the nPM1300 register model at I²C address
`0x6B`. The firmware's ordinary I²C and ADC paths see VBUS presence,
battery voltage and battery current direction. The case UART poll still
goes to the right lens, matching the captured case firmware protocol.

The existing normalized charge model supplies a whole-percent lens charge
and a power-delivery flag. During an explicit advance, Renode runs up to
the next change in either value before publishing new ADC inputs. Internal
firmware settling steps, including the UART injection delay, leave the
normalized charge clock alone. Reset restores the boot PMIC and clears
both lenses' modeled case state.

`case_insert` and `case_remove` target the right lens by default. In dual
firmware mode, `"lens": "left"` targets the left lens's PMIC. The first
insertion into an empty case sets the charge budget. While either lens
remains docked, another insertion uses the remaining budget even if it
supplies a different `soc`. Each lens with both contacts closed draws
one unit per virtual millisecond, including at full lens charge. With
both paths conducting, the case spends two units per millisecond. If
only one unit remains, it goes to the right lens. An open contact
prevents delivery to that lens and leaves the other lens's rate intact.
Depletion clears VBUS on both lenses. Omitting
`value` from an `i2c_reg` injection reads the selected register and emits a
`register_read` event. The optional `lens` field selects the read target.

The register encodings follow the nPM1300 product specification. A powered
lens sees a nominal 5 V VBUS ADC reading. The model uses 4.24 V at its
starting 84%. For other levels it looks up the ADC code that firmware 2.5.0.14 reported as that
percentage at rest.
Below full charge the current ADC uses a fixed small nonzero code in
charging mode. At full charge VBUS supplies the load and the modeled
battery current is zero. With no delivery the ADC reports discharge.
These values are simulation inputs. The table comes from the
firmware's own gauge, not from a measured G2 battery, and the charge current is not calibrated. Firmware fuel-gauge
percentage can differ from normalized charge. The model does not establish
physical docking signals, charger interrupt behavior or power-rail timing.

- [Nordic nPM1300 System Monitor](https://docs.nordicsemi.com/r/bundle/ps_npm1300/page/chapters/core_components/saadc/doc/frontpage.html)
- [Nordic nPM1300 Product Specification, VBUS registers](https://docs-be.nordicsemi.com/bundle/nPM1300_PS_v1.1/raw/resource/enus/nPM1300_PS_v1.1.pdf#page=24)
