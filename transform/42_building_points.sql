-- transform/42_building_points.sql
-- WHAT: one row per building in a flood band with no NSI point (grain key:
--   build_id), as a point, so the zoomed-out red and orange points include it.
--   The map draws these with the structure points and marks them with a dark
--   ring.
--
-- WHICH: lake.buildings with matched = false and flood_band 'SFHA' or
--   '0.2 PCT'. Buildings outside both get no point.
--
-- THE POINT: on the building's surface (ST_PointOnSurface), not its centroid,
--   which can fall outside an L-shaped or courtyard outline.
--
-- NOT NSI: no value or occupant data. These points add nothing to any count:
--   the town tables already count these buildings, from lake.buildings.
--
-- ON 2026-12-29: 6,444 points (3,819 SFHA, 2,625 0.2 PCT). Footprints: 968
--   under 50 m2, 3,013 from 50 to 100, 1,589 from 100 to 200, 874 of 200 or
--   more (measured in EPSG:5070). No size filter: the town counts have none.
CREATE OR REPLACE TABLE lake.building_points AS
SELECT build_id, flood_band, ST_PointOnSurface(geometry) AS geometry
FROM lake.buildings
WHERE NOT matched AND flood_band IN ('SFHA', '0.2 PCT')
ORDER BY build_id;
