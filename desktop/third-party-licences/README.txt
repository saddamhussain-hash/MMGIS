Database software shipped with NexSat Desktop, unmodified, as separate programs:

PostgreSQL 17.7 (PostgreSQL Licence). Binaries from EnterpriseDB:
  https://get.enterprisedb.com/postgresql/postgresql-17.7-1-windows-x64-binaries.zip
  Source: https://www.postgresql.org/ftp/source/v17.7/

PostGIS 3.7.0 bundle for PostgreSQL 17 (PostGIS is GPL-2.0-or-later; the bundle also carries GEOS, PROJ, GDAL and other
libraries under their own licences; the bundle's LICENSE file and PostGIS's COPYING are included here). Binaries from OSGeo:
  https://download.osgeo.org/postgis/windows/pg17/postgis-bundle-pg17-3.7.0x64.zip
  Source: https://postgis.net/source/ (postgis-3.7.0.tar.gz)

NexSat Desktop and MMGIS talk to this database only over a local network connection; they do not link to it.

Natural Earth

`app/data/natural-earth-land.geojson` is the 1:50m land layer from Natural Earth (naturalearthdata.com), with
coordinates rounded. Natural Earth is in the public domain. Land only; no political boundaries are included.
