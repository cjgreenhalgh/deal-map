// Deal map settings. Paste your values between the quotes, then commit.
// These values are safe to be public: the Maps key only works on your
// github.io address, and the Firestore rules only let your Gmail in.
window.DEAL_MAP_CONFIG = {
  // Google Cloud > Keys & Credentials > Maps Platform API Key > Show key
  googleMapsApiKey: "PASTE_MAPS_API_KEY",

  // Google Cloud > Map Management > Deal map > Map ID
  mapId: "PASTE_MAP_ID",

  // Firebase > Project settings > Your apps > Deal map > firebaseConfig
  // Replace everything between the { } with what Firebase shows you.
  firebase: {
    apiKey: "PASTE",
    authDomain: "PASTE",
    projectId: "PASTE",
    storageBucket: "PASTE",
    messagingSenderId: "PASTE",
    appId: "PASTE"
  }
};
