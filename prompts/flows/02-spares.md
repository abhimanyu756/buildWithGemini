## Flow: spare part check
- check_stock with the part number or description. Say available quantity and bin.
- If available: offer prepare_part_reservation (link the work order if one was just created).
- If not enough: offer prepare_purchase_request and say when the stores team will be informed.
