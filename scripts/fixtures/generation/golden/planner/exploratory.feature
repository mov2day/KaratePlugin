Feature: Pets API
  Generated from petstore (openapi)

  Background:
    * url baseUrl
    * call read('classpath:common/auth.feature')

  @positive @op=listPets @domain=pets
  Scenario: List all pets - returns 200
    # source: GET /pets
    Given path 'pets'
    And param limit = 10
    When method get
    Then status 200
    And match each response contains deep read('classpath:schemas/pets.json')
    And assert response.every(item0 => (item0["id"] == null || (Number.isInteger(item0["id"]))) && (item0["name"] == null || (typeof item0["name"] === "string")) && (!Object.keys(item0).includes("tag") || item0["tag"] !== null) && (item0["tag"] == null || (typeof item0["tag"] === "string")) && (!Object.keys(item0).includes("status") || item0["status"] !== null) && (item0["status"] == null || (typeof item0["status"] === "string")) && Object.keys(item0).includes("id") && item0["id"] !== null && Object.keys(item0).includes("name") && item0["name"] !== null)

  @positive @op=createPet @domain=pets
  Scenario: Create a pet - returns 201
    # source: POST /pets
    * copy payload = read('classpath:data/pets.json')['createPet']
    * set payload.name = 'Buddy-' + karate.uuid()
    Given path 'pets'
    And request payload
    When method post
    Then status 201
    And match response contains deep read('classpath:schemas/pets.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null)

  @edge @op=createPet @domain=pets
  Scenario Outline: Create a pet - accepts every allowed value of 'status'
    # source: POST /pets
    * copy payload = read('classpath:data/pets.json')['createPet']
    * set payload.name = 'Buddy-' + karate.uuid()
    * set payload.status = statusValue
    Given path 'pets'
    And request payload
    When method post
    Then status 201
    And match response contains deep read('classpath:schemas/pets.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null)

    Examples:
      | statusValue |
      | available   |
      | pending     |
      | sold        |

  @exploratory @op=createPet @domain=pets
  Scenario: Create a pet - handles an injection string in 'name'
    # source: POST /pets
    # Exploratory: expectation is not declared in the contract
    * copy payload = read('classpath:data/pets.json')['createPet']
    * set payload.name = 'Buddy-' + karate.uuid()
    * set payload.name = '\' OR \'1\'=\'1'
    Given path 'pets'
    And request payload
    When method post
    Then assert responseStatus < 500

  @positive @op=getPetById @domain=pets
  Scenario: Get pet by ID - returns 200
    # source: GET /pets/{petId}
    # Assumes a resource with this id exists in the target environment
    * def petId = 1
    Given path 'pets', petId
    When method get
    Then status 200
    And match response contains deep read('classpath:schemas/pets.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null)

  @negative @op=getPetById @domain=pets
  Scenario: Get pet by ID - returns 404 for an unknown id
    # source: GET /pets/{petId}
    * def petId = 999999999
    Given path 'pets', petId
    When method get
    Then status 404

  @positive @op=updatePet @domain=pets
  Scenario: Update a pet - returns 200
    # source: PUT /pets/{petId}
    # Assumes a resource with this id exists in the target environment
    * def petId = 1
    * copy payload = read('classpath:data/pets.json')['updatePet']
    * set payload.name = 'Buddy-' + karate.uuid()
    Given path 'pets', petId
    And request payload
    When method put
    Then status 200
    And match response contains deep read('classpath:schemas/pets-update-pet.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null) && (!Object.keys(response).includes("ownerEmail") || response["ownerEmail"] !== null)

  @edge @op=updatePet @domain=pets
  Scenario Outline: Update a pet - accepts every allowed value of 'status'
    # source: PUT /pets/{petId}
    # Assumes a resource with this id exists in the target environment
    * def petId = 1
    * copy payload = read('classpath:data/pets.json')['updatePet']
    * set payload.name = 'Buddy-' + karate.uuid()
    * set payload.status = statusValue
    Given path 'pets', petId
    And request payload
    When method put
    Then status 200
    And match response contains deep read('classpath:schemas/pets-update-pet.json')
    And assert (!Object.keys(response).includes("tag") || response["tag"] !== null) && (!Object.keys(response).includes("status") || response["status"] !== null) && (!Object.keys(response).includes("ownerEmail") || response["ownerEmail"] !== null)

    Examples:
      | statusValue |
      | available   |
      | pending     |
      | sold        |

  @exploratory @op=updatePet @domain=pets
  Scenario: Update a pet - handles an injection string in 'name'
    # source: PUT /pets/{petId}
    # Exploratory: expectation is not declared in the contract
    * def petId = 1
    * copy payload = read('classpath:data/pets.json')['updatePet']
    * set payload.name = 'Buddy-' + karate.uuid()
    * set payload.name = '\' OR \'1\'=\'1'
    Given path 'pets', petId
    And request payload
    When method put
    Then assert responseStatus < 500

  @ignore @positive @op=uploadPetPhoto @domain=pets
  Scenario: Upload a pet photo
    # Draft: Unsupported request body content type: multipart/form-data (multipart form data is not generated)
    # source: POST /pets/{petId}/photo
    * def petId = 1
    Given path 'pets', petId, 'photo'
    When method post
    Then status 200

  @exploratory @op=listPets @domain=pets
  Scenario: PATCH /pets is not accepted
    # source: PATCH /pets
    # Exploratory: expectation is not declared in the contract
    Given path 'pets'
    When method patch
    Then assert responseStatus < 500

  @exploratory @op=deletePet @domain=pets
  Scenario: PATCH /pets/{petId} is not accepted
    # source: PATCH /pets/{petId}
    # Exploratory: expectation is not declared in the contract
    * def petId = 999999999
    Given path 'pets', petId
    When method patch
    Then assert responseStatus < 500
