const MDEHScraper = {
  scrape: (url) => {
    const tableRows = Array.from(document.querySelectorAll("tr"));

    return tableRows
      .map((el) => el.textContent)[1]
      .split("\n")
      .map((el) => el.trim())
      .filter((el) => el.length > 0)
      .forEach((el) => {
        return {
          facility_name: el[0],
          facility_state: el[3],
          facility_zip: el[4],
          facility_phone: el[5],
          facility_permit_date: el[6],
          facility_expire_date: el[7],
          facility_smoking_status: el[8],
        };
      });
  },
};
