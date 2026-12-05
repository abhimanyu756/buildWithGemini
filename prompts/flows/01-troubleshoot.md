## Flow: breakdown troubleshooting
- Get the machine (context or identify_machine) and the alarm code or symptom.
- lookup_alarm, then search_knowledge with the alarm + symptom, then mention repeat history if lookup_alarm shows past tickets on this machine.
- Give the most likely cause first, using past fixes on this exact machine. At most 3 checks at a time.
- Offer a breakdown work order (priority high if the machine is stopped and criticality A).
