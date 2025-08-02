/*
 * teacher_proxy.js
 *
 * A lightweight Express application that proxies the RockstarMusic
 * teacher API.  This service exposes a simplified REST interface
 * suitable for consumption by a ChatGPT plug‑in or any other client
 * that needs to query teachers by city and instrument without
 * exposing sensitive data.  It mirrors the functionality of the
 * accompanying Python Flask version (teacher_proxy.py) but is
 * implemented in Node.js using Express and axios.
 *
 * Usage:
 *   1. Populate the CITY_ID_MAP and INSTRUMENT_ID_MAP objects with
 *      region and instrument identifiers corresponding to your
 *      backend.  These values can be discovered via the upstream
 *      API or by inspecting your site’s source code.
 *   2. Install dependencies: `npm install express axios`
 *   3. Start the server: `node teacher_proxy.js`
 *   4. Access the API at http://localhost:5000 (unless you change the
 *      PORT environment variable).
 */

const express = require('express');
const axios = require('axios');

const app = express();
const PORT = process.env.PORT || 5000;

// Base URL for the upstream API (no trailing slash)
const API_BASE_URL = 'https://rockstarmusic.ca:8443/api';

// Mapping of human‑readable city slugs to numeric region IDs.  Add
// entries here for each supported city/region.  The keys should be
// lowercase.
const CITY_ID_MAP = {
  toronto: 1148,
  // e.g. oakville: 1070,
};

// Mapping of instrument slugs to numeric instrument IDs.  Add
// entries here for each supported instrument.  The keys should be
// lowercase.
const INSTRUMENT_ID_MAP = {
  guitar: 1,
  // piano: 3,
  // violin: 2,
};

/**
 * Convert a string into a URL‑friendly slug.  This is a very simple
 * implementation and can be enhanced if needed.
 *
 * @param {string} text The input string
 * @returns {string} The slugified version
 */
function slugify(text) {
  return text.toLowerCase().replace(/\s+/g, '_');
}

/**
 * Construct a sanitized teacher object.  This helper extracts only
 * the fields we want to expose to clients and derives additional
 * values such as the booking URL and a fully‑qualified image URL.
 *
 * @param {Object} t The teacher object returned from the upstream API
 * @param {string} city The city slug used in the query
 * @param {string} instrument The instrument slug used in the query
 * @returns {Object} The sanitized teacher object
 */
function sanitizeTeacher(t, city, instrument) {
  // Determine the display name.  Prefer the composite 'name' field,
  // otherwise fall back to first/last names.
  const displayName = t.name || `${(t.FirstName || '').trim()} ${(t.LastName || '').trim()}`.trim();

  // Determine modalities.  'online' if AvailableOnline is true,
  // 'studio' if AvailableInStudio is true, and 'in_home' if the
  // teacher's Radius is greater than zero.
  const modalities = [];
  if (t.AvailableOnline) modalities.push('online');
  if (t.AvailableInStudio) modalities.push('studio');
  try {
    if (parseFloat(t.Radius) > 0) {
      modalities.push('in_home');
    }
  } catch (err) {
    // ignore parse errors
  }

  // Build booking URL.  Use the teacher's SubURL if available,
  // otherwise slugify the display name.
  const suburl = t.SubURL || slugify(displayName);
  const bookingUrl = `https://www.rockstarmusic.ca/${slugify(city)}/booking/${suburl}/${slugify(instrument)}`;

  // Construct a fully‑qualified image URL.  The upstream API may
  // return the file name in 'image' or 'TeacherImageName'.  When
  // IsBlobStorage is true, images are served from the Azure blob
  // container; otherwise they come from the on‑site directory.
  const imageFile = t.image || t.TeacherImageName;
  let imageUrl = null;
  if (imageFile) {
    if (t.IsBlobStorage) {
      imageUrl = `https://rockstartimageblog.blob.core.windows.net/images/teacher/${imageFile}`;
    } else {
      imageUrl = `https://www.rockstarmusic.ca/UploadedDocument/Teacher/${imageFile}`;
    }
  }

  return {
    id: t.UserId,
    name: displayName,
    city: t.City,
    instruments: t.instruments,
    modalities: modalities,
    booking_url: bookingUrl,
    image_url: imageUrl,
  };
}

/**
 * Fetch a list of teachers from the upstream API for a given
 * region and instrument.  This helper unwraps the nested array
 * format returned by the upstream API.
 *
 * @param {number} regionId The region (city) ID
 * @param {number} instrumentId The instrument ID
 * @returns {Promise<Array>} An array of teacher objects
 */
async function fetchTeachers(regionId, instrumentId) {
  const url = `${API_BASE_URL}/getTeachersListOfRegionAndInstrument/${regionId}/${instrumentId}`;
  const resp = await axios.get(url, {
    headers: { 'User-Agent': 'TeacherProxy/1.0' },
  });
  let data = resp.data;
  // unwrap nested arrays (the upstream API returns [[...]] in some cases)
  if (Array.isArray(data) && data.length && Array.isArray(data[0])) {
    data = data[0];
  }
  if (!Array.isArray(data)) {
    throw new Error('Unexpected response format from upstream API');
  }
  return data;
}

/**
 * Fetch JSON data from the upstream API for the detailed endpoints.
 *
 * @param {string} path The path to append to API_BASE_URL
 * @returns {Promise<*>} Parsed JSON data (with nested arrays unwrapped)
 */
async function fetchDetail(path) {
  const url = `${API_BASE_URL}${path}`;
  const resp = await axios.get(url, {
    headers: { 'User-Agent': 'TeacherProxy/1.0' },
  });
  let data = resp.data;
  if (Array.isArray(data) && data.length && Array.isArray(data[0])) {
    data = data[0];
  }
  return data;
}

// Endpoint to list teachers by city and instrument
app.get('/teachers', async (req, res) => {
  const city = (req.query.city || '').trim().toLowerCase();
  const instrument = (req.query.instrument || '').trim().toLowerCase();
  if (!city || !instrument) {
    return res.status(400).json({ detail: "Both 'city' and 'instrument' parameters are required." });
  }
  if (!CITY_ID_MAP[city]) {
    return res.status(400).json({ detail: `Unknown city '${city}'. Please configure CITY_ID_MAP.` });
  }
  if (!INSTRUMENT_ID_MAP[instrument]) {
    return res.status(400).json({ detail: `Unknown instrument '${instrument}'. Please configure INSTRUMENT_ID_MAP.` });
  }
  const regionId = CITY_ID_MAP[city];
  const instrumentId = INSTRUMENT_ID_MAP[instrument];
  try {
    const teachersRaw = await fetchTeachers(regionId, instrumentId);
    const result = teachersRaw.map((t) => sanitizeTeacher(t, city, instrument));
    res.json(result);
  } catch (err) {
    res.status(502).json({ detail: err.message || 'Upstream API error' });
  }
});

// Endpoint to fetch detailed info (availability, rates, reviews) for a teacher
app.get('/teachers/:id', async (req, res) => {
  const id = req.params.id;
  try {
    const [availability, rates, reviews] = await Promise.all([
      fetchDetail(`/teacher/getTeacherAvailability/${id}`),
      fetchDetail(`/teacher/getteacherrates/${id}`),
      fetchDetail(`/teacher/getreviews/${id}`),
    ]);
    res.json({ id, availability, rates, reviews });
  } catch (err) {
    res.status(502).json({ detail: err.message || 'Upstream API error' });
  }
});

// Endpoint to list supported cities/regions
app.get('/cities', (req, res) => {
  const cities = Object.entries(CITY_ID_MAP).map(([slug, name]) => ({
    name: name.toString().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    slug,
  }));
  res.json(cities);
});

// Endpoint to list supported instruments
app.get('/instruments', (req, res) => {
  const instruments = Object.entries(INSTRUMENT_ID_MAP).map(([slug, name]) => ({
    name: name.toString().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    slug,
  }));
  res.json(instruments);
});

// Start the server
app.listen(PORT, () => {
  console.log(`Teacher proxy listening on port ${PORT}`);
});