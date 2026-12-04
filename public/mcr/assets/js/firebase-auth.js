/**
 * ============================================================================
 * ORBIZ MCR SYSTEM - FIREBASE CONFIGURATION
 * Architected & Developed by : S. Hasbi Hazli Raihan (haz;labs)
 * ============================================================================
 */

const firebaseConfig = {
    apiKey: "AIzaSyCcRkeK6_0aOM052_X1qtxJJQ5Hc3m4dq4",
    authDomain: "orbiz-ls-dash.firebaseapp.com",
    databaseURL: "https://orbiz-ls-dash-default-rtdb.firebaseio.com",
    projectId: "orbiz-ls-dash",
    storageBucket: "orbiz-ls-dash.firebasestorage.app"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.database();
const auth = firebase.auth();

auth.signInAnonymously().catch(e => console.error("Auth Error:", e.message));