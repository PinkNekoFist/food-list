# Google Maps setup

[繁體中文](google-maps.md) | English

This is optional. The default OpenStreetMap is free and needs no key. With a Google key, the page uses Google Maps and shows Google's photos and reviews for each place.

> [!WARNING]
> Anyone can see a key used on a web page. Set up every limit below before putting the key in `config.js`. Otherwise, it can be abused and cost you money.

## Steps

1. Create a project in [Google Cloud](https://console.cloud.google.com/) and set up a billing account.
2. Enable "Maps JavaScript API" and "Places UI Kit".
3. Create an API key.
4. Restrict the key to `https://<account>.github.io/*`.
5. Restrict the key to the two services from step 2.
6. Set a daily usage limit for both services, for example 300 each, and confirm that it is active.
7. Put the key in `googleMapsKey` in `config.js`.

Budget alerts only send email. They do not stop charges. The daily limit in step 6 is what actually stops usage.

## Usage

| Action                               | Usage           |
| ------------------------------------ | --------------- |
| Opening the page once                | 1 map load      |
| Scrolling to a new place in the list | 1 place request |
| Opening the info card of a new place | 1 place request |

Set `googleListPhotos` to `false` to stop the list from using place requests.

As of December 2026, each service includes 10,000 free uses per month. See [Google's price list](https://developers.google.com/maps/billing-and-pricing/pricing) for current prices.

## FAQ

### What happens if the key is invalid or the limit is reached?

The map switches to OpenStreetMap, or place details come from `places.json` instead.
