/**
 * How much of a currency an integer amount means, in the browser.
 *
 * The mirror of apps/api/src/billing/money.ts, and it exists for the same
 * reason: every amount the API sends is a whole number of the currency's MINOR
 * unit, and for most currencies that is a hundredth while for XOF it is the
 * franc. Dividing by 100 on faith prints "60.00 XOF" for six thousand francs,
 * which is wrong by two orders of magnitude in the direction that makes a
 * customer think your product is cheap until they are charged.
 *
 * Kept deliberately tiny and loaded before any page that shows a price.
 */
(function (global) {
  "use strict";

  var MINOR_UNITS = { USD: 100, NGN: 100, GHS: 100, ZAR: 100, KES: 100, XOF: 1 };

  function per(currency) {
    var n = MINOR_UNITS[String(currency || "USD").toUpperCase()];
    return typeof n === "number" ? n : 100;
  }

  global.HarmonyMoney = {
    minorUnitsPerMajor: per,
    isZeroDecimal: function (currency) { return per(currency) === 1; },
    /** 1000 USD -> "10.00 USD"; 6000 XOF -> "6,000 XOF". */
    format: function (minor, currency) {
      if (minor === null || minor === undefined || isNaN(Number(minor))) return null;
      var code = String(currency || "USD").toUpperCase();
      var ratio = per(code);
      if (ratio === 1) return Math.round(Number(minor)).toLocaleString("en-US") + " " + code;
      return (Number(minor) / ratio).toFixed(2) + " " + code;
    },
  };
})(window);
