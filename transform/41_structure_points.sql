-- transform/41_structure_points.sql
-- WHAT: one row per NSI point on the map (grain key: fd_id): the in_aoi,
--   non-phantom points of lake.structures_master, with the flood band the map
--   shows for them.
--
-- FLOOD BAND FOLLOWS THE BUILDING: flood_band is the band of the point's
--   linked building (lake.buildings, from the outline: FEMA's any-part rule,
--   transform 40), so a point is shaded like its building and agrees with the
--   town counts. A point with no linked building keeps the band at its own
--   location. flood_band_point always holds that point band (transform 10).
--
-- THE LINK: structures_master.building_id, the nearest building within 20 m.
--   It gives the same link as transform 40: 357,332 points, and every
--   building's n_nsi equals its number of points here (2026-12-29).
--
-- fema_zone stays the FEMA zone at the point itself.
--
-- ON 2026-12-29: 360,613 points; 6,160 differ from their point band (6,123 to
--   a higher-risk band, 37 to a lower one, where the point is in a zone its
--   building does not touch).
--
-- NOT CHANGED: lake.structures_master, and huc12_summary and huc12_occupancy,
--   which still count by the point band.
CREATE OR REPLACE TABLE lake.structure_points AS
SELECT s.fd_id, s.building_id, s.occtype,
       coalesce(b.flood_band, s.flood_band) AS flood_band,
       s.flood_band AS flood_band_point,
       s.fema_zone, s.huc12, s.val_struct,
       s.pop2amu65, s.pop2amo65, s.pop2pmu65, s.pop2pmo65,
       s.geometry
FROM lake.structures_master s
LEFT JOIN lake.buildings b ON b.build_id = s.building_id
WHERE s.in_aoi AND NOT s.is_phantom
ORDER BY s.fd_id;
