# Deal map

Private deal pipeline on Google Maps: properties, owner contacts, call/email log, follow-ups, CSV import/export.

- Live at https://cjgreenhalgh.github.io/deal-map/
- Map: Google Maps JavaScript API + Places API (New), project "Deal Map" in Google Cloud
- Data and sign-in: Firebase project "Deal Map Data" (Firestore + Google sign-in)
- Settings: `config.js`

Only the Gmail named in the Firestore rules can read or write data.
