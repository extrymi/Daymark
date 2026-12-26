/**
 * 100% Offline Procedural Weather, Time-of-Day, Season & World Palettes.
 * Strictly season-consistent: NEVER rain in winter, NEVER snow in summer!
 */

export const SEASONS = {
  spring: { id: 'spring', name: 'Весна', allowedWeather: ['clear', 'wind', 'rain'] },
  summer: { id: 'summer', name: 'Лето', allowedWeather: ['clear', 'wind', 'rain'] },
  autumn: { id: 'autumn', name: 'Осень', allowedWeather: ['clear', 'wind', 'rain'] },
  winter: { id: 'winter', name: 'Зима', allowedWeather: ['clear', 'wind', 'snow'] },
};

export const WEATHER_RU = {
  clear: 'Ясно',
  wind: 'Ветерок',
  rain: 'Дождь',
  snow: 'Снег',
};

export const TIME_RU = {
  morning: 'Утро',
  day: 'День',
  sunset: 'Закат',
  night: 'Ночь',
};

export const WORLD_PALETTES = {
  cozy: {
    id: 'cozy',
    name: 'Тёплый уют',
    tint: 'rgba(255, 196, 120, 0.04)',
    nightTint: 'rgba(18, 28, 56, 0.28)',
    sunsetTint: 'rgba(220, 118, 62, 0.14)',
  },
  dark_fantasy: {
    id: 'dark_fantasy',
    name: 'Сумеречное фэнтези',
    tint: 'rgba(110, 88, 175, 0.09)',
    nightTint: 'rgba(16, 14, 38, 0.36)',
    sunsetTint: 'rgba(165, 76, 118, 0.16)',
  },
  nostalgia: {
    id: 'nostalgia',
    name: 'Тёплая ностальгия',
    tint: 'rgba(232, 185, 125, 0.08)',
    nightTint: 'rgba(32, 26, 42, 0.30)',
    sunsetTint: 'rgba(235, 145, 82, 0.18)',
  },
};

export function detectLocalSeason(dateObj = new Date()) {
  const m = dateObj.getMonth() + 1;
  if (m === 12 || m <= 2) return 'winter';
  if (m >= 3 && m <= 5) return 'spring';
  if (m >= 6 && m <= 8) return 'summer';
  return 'autumn';
}

export function detectLocalTimeOfDay(dateObj = new Date()) {
  const h = dateObj.getHours();
  if (h >= 5 && h <= 10) return 'morning';
  if (h >= 11 && h <= 16) return 'day';
  if (h >= 17 && h <= 20) return 'sunset';
  return 'night';
}

export function sanitizeWeatherForSeason(weather, season) {
  const spec = SEASONS[season] || SEASONS.autumn;
  if (spec.allowedWeather.includes(weather)) return weather;
  // Safe seasonal fallback: winter -> snow, summer/spring/autumn -> rain or wind
  if (season === 'winter' && weather === 'rain') return 'snow';
  if (season !== 'winter' && weather === 'snow') return 'wind';
  return 'clear';
}

export function deterministicWeatherForSlot(season, dateObj = new Date()) {
  const spec = SEASONS[season] || SEASONS.autumn;
  const slot = Math.floor(dateObj.getTime() / (3 * 3600 * 1000));
  // Deterministic pseudo-random weighted toward cozy clear/wind with periodic rain/snow
  const hash = Math.abs(Math.sin(slot * 12.9898 + 78.233) * 43758.5453) % 1;
  if (hash < 0.42) return 'clear';
  if (hash < 0.72) return 'wind';
  return spec.allowedWeather[spec.allowedWeather.length - 1];
}

export function getSkyColors(timeOfDay, season) {
  if (timeOfDay === 'morning') {
    return season === 'winter'
      ? ['#6d89ad', '#a7c0d8', '#e8d7c5']
      : ['#5a7fa8', '#9ec1d6', '#f2cfa4'];
  }
  if (timeOfDay === 'day') {
    return season === 'winter'
      ? ['#5a7ca5', '#92b3d1', '#cedde9']
      : ['#3e77b6', '#79b2de', '#c7e2f2'];
  }
  if (timeOfDay === 'sunset') {
    return ['#362a52', '#9c4c5d', '#e89658'];
  }
  return ['#0b1020', '#16203a', '#233152'];
}

export function getFoliageColors(season, timeOfDay) {
  const dark = timeOfDay === 'night';
  if (season === 'winter') {
    return {
      hillFar: dark ? '#27354a' : '#7b8fa8',
      hillNear: dark ? '#344760' : '#a8bdd2',
      tree: dark ? '#243442' : '#4a6578',
      ground: dark ? '#2c3d52' : '#b7cadc',
    };
  }
  if (season === 'autumn') {
    return {
      hillFar: dark ? '#2a2233' : '#5e4c5a',
      hillNear: dark ? '#3c2a2a' : '#855138',
      tree: dark ? '#4a2e22' : '#b56332',
      ground: dark ? '#2f2925' : '#6c5a3c',
    };
  }
  if (season === 'spring') {
    return {
      hillFar: dark ? '#1d2d35' : '#4f7a72',
      hillNear: dark ? '#243d34' : '#568d5f',
      tree: dark ? '#224130' : '#65a35d',
      ground: dark ? '#203329' : '#56874e',
    };
  }
  // summer
  return {
    hillFar: dark ? '#1a2b34' : '#3f6e70',
    hillNear: dark ? '#203b2f' : '#3d7d4d',
    tree: dark ? '#1b3b28' : '#3b7c43',
    ground: dark ? '#1d3326' : '#477c43',
  };
}
